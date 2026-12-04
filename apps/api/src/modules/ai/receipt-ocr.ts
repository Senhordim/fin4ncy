import {
  DEFAULT_CURRENCY,
  parseDecimalToCents,
  type TransactionDraft,
} from '@fin4ncy/shared';
import type { DbExecutor } from '@fin4ncy/db';
import { z } from 'zod';
import { categorizeTransaction } from './categorization-pipeline.js';
import { aiCircuitBreaker } from './circuit-breaker.js';
import { resolveLlmConfig } from './llm-categorizer.js';
import { redactPii } from './pii.js';

export interface ExtractReceiptDraftInput {
  userId: string;
  bytes: Uint8Array;
  mimeType: string;
  qrCodeText?: string | null;
  runDb?: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T>;
}

const visionReceiptSchema = z.object({
  merchant_name: z.string().min(1).max(160),
  description: z.string().min(1).max(200),
  raw_total: z.union([z.string(), z.number()]),
  iso_date: z.string().nullable().optional(),
  confidence: z.number().min(0).max(1),
});

interface NfceParsedData {
  merchantName: string;
  description: string;
  amountCents: number;
  occurredAt: string;
  accessKey: string | null;
}

/**
 * Deterministic parser for Brazilian NFC-e / SAT QR Code payloads.
 * Supports URL query params (`vNF`, `valor`, `dhEmi`, `xNome`, `chNFe`, `p`)
 * and pipe-delimited NFC-e strings.
 */
export function parseNfceQrCode(qrCodeText: string, now: Date = new Date()): NfceParsedData | null {
  const trimmed = qrCodeText.trim();
  if (!trimmed) {
    return null;
  }

  let amountCents = 0;
  let merchantName = 'Estabelecimento NFC-e';
  let occurredAt = now.toISOString();
  let accessKey: string | null = null;

  try {
    const url = new URL(trimmed);
    const vnf = url.searchParams.get('vNF') ?? url.searchParams.get('valor');
    if (vnf) {
      amountCents = parseDecimalToCents(vnf);
    }
    const xNome = url.searchParams.get('xNome') ?? url.searchParams.get('estabelecimento');
    if (xNome?.trim()) {
      merchantName = redactPii(xNome.trim()).slice(0, 120);
    }
    const dhEmi = url.searchParams.get('dhEmi') ?? url.searchParams.get('data');
    if (dhEmi) {
      const parsedDate = new Date(dhEmi);
      if (!Number.isNaN(parsedDate.getTime())) {
        occurredAt = parsedDate.toISOString();
      }
    }
    const chNfe = url.searchParams.get('chNFe') ?? url.searchParams.get('p');
    if (chNfe) {
      const parts = chNfe.split('|');
      const keyCandidate = parts[0]?.replace(/\D/g, '') ?? '';
      if (keyCandidate.length === 44) {
        accessKey = keyCandidate;
      }
      // Some SAT/NFC-e pipe payloads encode amount in part index 5 or similar
      if (amountCents === 0) {
        for (const segment of parts.slice(1)) {
          if (/^\d+[.,]\d{2}$/.test(segment)) {
            amountCents = parseDecimalToCents(segment);
            break;
          }
        }
      }
    }
  } catch {
    // Not a URL — check pipe-delimited SAT/NFC-e payload
    const parts = trimmed.split('|');
    const keyCandidate = parts[0]?.replace(/\D/g, '') ?? '';
    if (keyCandidate.length === 44) {
      accessKey = keyCandidate;
    }
    for (const part of parts) {
      if (amountCents === 0 && /^\d+[.,]\d{2}$/.test(part.trim())) {
        amountCents = parseDecimalToCents(part.trim());
      }
    }
  }

  if (amountCents <= 0 && !accessKey) {
    return null;
  }

  return {
    merchantName,
    description: `Nota fiscal ${merchantName}`,
    amountCents: amountCents > 0 ? amountCents : 0,
    occurredAt,
    accessKey,
  };
}

/**
 * Extracts one or more `TransactionDraft` items from a receipt image:
 *  1. Priority 1: Deterministic Brazilian NFC-e / SAT QR Code shortcut (cost $0, ~100% precision)
 *  2. Priority 2: Vision LLM structured extraction when live provider is configured
 *  3. Fallback: Deterministic mock draft in `AI_MOCK_MODE=true` or offline dev/test
 */
export async function extractReceiptDraft(
  db: DbExecutor,
  input: ExtractReceiptDraftInput,
): Promise<TransactionDraft[]> {
  const now = new Date();
  const runCategorization = (params: Parameters<typeof categorizeTransaction>[1]) =>
    input.runDb
      ? input.runDb((tx) => categorizeTransaction(tx, params))
      : categorizeTransaction(db, params);

  // Priority 1: NFC-e QR Code deterministic shortcut
  if (input.qrCodeText) {
    const nfce = parseNfceQrCode(input.qrCodeText, now);
    if (nfce) {
      const categorization =
        nfce.amountCents > 0
          ? await runCategorization({
              userId: input.userId,
              description: nfce.description,
              merchantName: nfce.merchantName,
              amountCents: nfce.amountCents,
              type: 'expense',
            })
          : {
              categoryId: null,
              confidenceScore: 0,
              categorizationSource: 'uncategorized' as const,
              needsReview: true,
              rationale: 'Chave NFC-e detectada; confirme o valor total.',
            };

      const uncertainFields: string[] = [];
      if (nfce.amountCents <= 0) uncertainFields.push('amount_cents');
      uncertainFields.push('account_id');
      if (!categorization.categoryId || categorization.needsReview) {
        uncertainFields.push('category_id');
      }

      return [
        {
          description: nfce.description,
          merchant_name: nfce.merchantName,
          amount_cents: nfce.amountCents,
          currency: DEFAULT_CURRENCY,
          type: 'expense',
          occurred_at: nfce.occurredAt,
          account_id: null,
          category_id: categorization.categoryId,
          confidence_score: categorization.confidenceScore,
          categorization_source: categorization.categorizationSource,
          overall_confidence: nfce.amountCents > 0 ? 0.94 : 0.65,
          uncertain_fields: uncertainFields,
          rationale: `Extraído via QR Code NFC-e. ${categorization.rationale ?? ''}`.trim(),
          raw_input: redactPii(input.qrCodeText).slice(0, 200),
        },
      ];
    }
  }

  // Priority 2: Vision LLM (or explicit AI_MOCK_MODE=true demo draft)
  const isExplicitMock = process.env.AI_MOCK_MODE === 'true';
  const config = resolveLlmConfig();

  let merchantName = '';
  let description = '';
  let amountCents = 0;
  let occurredAt = now.toISOString();
  let ocrConfidence = 0;

  if (isExplicitMock) {
    merchantName = 'Supermercado Central';
    description = 'Compra via recibo (Supermercado Central)';
    amountCents = 12490;
    ocrConfidence = 0.86;
  } else {
    if (!config.apiKey) {
      throw new Error('Receipt OCR provider not configured (missing LLM API key).');
    }
    if (!aiCircuitBreaker.canExecute('balanced')) {
      throw new Error('Receipt OCR circuit breaker is open.');
    }

    const visionModel = process.env.AI_BALANCED_MODEL?.trim() || config.model;
    const base64Image = Buffer.from(input.bytes).toString('base64');

    let response: Response;
    try {
      response = await fetch(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: visionModel,
          temperature: 0.1,
          max_tokens: 512,
          messages: [
            {
              role: 'system',
              content:
                'Extraia estabelecimento, descrição curta, valor total bruto e data ISO de um recibo/cupom fiscal brasileiro. Retorne JSON estrito.',
            },
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Extraia os dados principais deste recibo fiscal:' },
                {
                  type: 'image_url',
                  image_url: {
                    url: `data:${input.mimeType || 'image/jpeg'};base64,${base64Image}`,
                  },
                },
              ],
            },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'receipt_extraction',
              strict: true,
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['merchant_name', 'description', 'raw_total', 'iso_date', 'confidence'],
                properties: {
                  merchant_name: { type: 'string' },
                  description: { type: 'string' },
                  raw_total: { anyOf: [{ type: 'string' }, { type: 'number' }] },
                  iso_date: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                  confidence: { type: 'number', minimum: 0, maximum: 1 },
                },
              },
            },
          },
        }),
        signal: AbortSignal.timeout(12_000),
      });
    } catch (err) {
      aiCircuitBreaker.recordFailure('balanced');
      throw err instanceof Error ? err : new Error('Receipt OCR provider request failed.');
    }

    if (!response.ok) {
      aiCircuitBreaker.recordFailure('balanced');
      throw new Error(`Receipt OCR provider failed with HTTP ${response.status}.`);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = payload.choices?.[0]?.message?.content;
    if (!raw) {
      aiCircuitBreaker.recordFailure('balanced');
      throw new Error('Receipt OCR provider returned an empty response.');
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      aiCircuitBreaker.recordFailure('balanced');
      throw new Error('Receipt OCR provider returned invalid JSON.');
    }

    const parsed = visionReceiptSchema.safeParse(parsedJson);
    if (!parsed.success) {
      aiCircuitBreaker.recordFailure('balanced');
      throw new Error('Receipt OCR provider returned an invalid extraction payload.');
    }

    aiCircuitBreaker.recordSuccess('balanced');
    merchantName = redactPii(parsed.data.merchant_name);
    description = redactPii(parsed.data.description);
    amountCents = parseDecimalToCents(String(parsed.data.raw_total));
    ocrConfidence = Number(parsed.data.confidence.toFixed(3));
    if (parsed.data.iso_date) {
      const dt = new Date(parsed.data.iso_date);
      if (!Number.isNaN(dt.getTime())) {
        occurredAt = dt.toISOString();
      }
    }
  }

  const categorization = await runCategorization({
    userId: input.userId,
    description,
    merchantName,
    amountCents,
    type: 'expense',
  });

  const uncertainFields: string[] = ['account_id'];
  if (!categorization.categoryId || categorization.needsReview) {
    uncertainFields.push('category_id');
  }

  return [
    {
      description,
      merchant_name: merchantName,
      amount_cents: amountCents,
      currency: DEFAULT_CURRENCY,
      type: 'expense',
      occurred_at: occurredAt,
      account_id: null,
      category_id: categorization.categoryId,
      confidence_score: categorization.confidenceScore,
      categorization_source: categorization.categorizationSource,
      overall_confidence: Number(
        Math.min(ocrConfidence, categorization.confidenceScore || 0.7).toFixed(3),
      ),
      uncertain_fields: uncertainFields,
      rationale: categorization.rationale ?? 'Extraído via OCR de recibo.',
    },
  ];
}
