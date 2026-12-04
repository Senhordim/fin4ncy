import {
  DEFAULT_CURRENCY,
  normalizeDescription,
  parseDecimalToCents,
  type TransactionDraft,
  type TransactionType,
} from '@fin4ncy/shared';
import { accounts, and, eq, isNull, type DbExecutor } from '@fin4ncy/db';
import { z } from 'zod';
import { categorizeTransaction } from './categorization-pipeline.js';
import { aiCircuitBreaker } from './circuit-breaker.js';
import { resolveLlmConfig } from './llm-categorizer.js';
import { redactPii } from './pii.js';

export interface ParseTransactionTextInput {
  userId: string;
  text: string;
  defaultAccountId?: string | null;
  now?: Date;
  runDb?: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T>;
}

export interface TranscribeAudioInput {
  bytes: Uint8Array;
  mimeType: string;
  filename?: string;
}

export interface TranscribeAudioResult {
  text: string;
  provider: 'openai' | 'mock';
}

interface UserAccountOption {
  id: string;
  name: string;
  type: string;
}

interface ExtractedFields {
  amountCents: number;
  type: TransactionType;
  occurredAt: string;
  description: string;
  merchantName: string | null;
  accountId: string | null;
  parserConfidence: number;
}

const llmParseSchema = z.object({
  raw_amount: z.union([z.string(), z.number()]).nullable(),
  type: z.enum(['expense', 'income', 'transfer']),
  relative_days_offset: z.number().int().min(-365).max(30).nullable().optional(),
  iso_date: z.string().nullable().optional(),
  merchant_name: z.string().max(120).nullable(),
  description: z.string().min(1).max(200),
  matched_account_id: z.string().nullable().optional(),
  confidence: z.number().min(0).max(1),
});

function extractAmountCentsDeterministic(text: string): number {
  // Match Brazilian currency patterns like "R$ 1.250,90", "89,90", "120 reais", "45.50"
  const currencyMatch = text.match(
    /(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+,\d{1,2}|\d+,\d{1,2}|\d+\.\d{1,2}|\d+(?=\s*(?:reais|real|conto|contos|pila|brl)\b))/i,
  );
  if (currencyMatch?.[1]) {
    try {
      return parseDecimalToCents(currencyMatch[1]);
    } catch {
      // fall through
    }
  }

  // Fallback: standalone integer after action verb ("paguei 50 no uber", "gastei 120 mercado")
  const verbNumberMatch = text.match(
    /\b(?:paguei|gastei|comprei|recebi|transferi|pix\s+de|valor\s+de|de)\s+(?:r\$\s*)?(\d{1,6})\b/i,
  );
  if (verbNumberMatch?.[1]) {
    const parsed = Number.parseInt(verbNumberMatch[1], 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed * 100;
    }
  }

  return 0;
}

function detectTransactionTypeDeterministic(normalized: string): TransactionType {
  if (
    /\b(transferi|transferencia|enviei para minha|mandei para minha|entre contas)\b/.test(
      normalized,
    )
  ) {
    return 'transfer';
  }
  if (
    /\b(recebi|salario|holerite|freela|freelance|rendimento|dividendo|entrou|ganhei|reembolso)\b/.test(
      normalized,
    )
  ) {
    return 'income';
  }
  return 'expense';
}

function extractOccurredAtDeterministic(text: string, now: Date): string {
  const normalized = normalizeDescription(text);
  const target = new Date(now.getTime());

  if (/\banteontem\b/.test(normalized)) {
    target.setUTCDate(target.getUTCDate() - 2);
    return target.toISOString();
  }
  if (/\bontem\b/.test(normalized)) {
    target.setUTCDate(target.getUTCDate() - 1);
    return target.toISOString();
  }
  if (/\bhoje\b/.test(normalized)) {
    return target.toISOString();
  }

  // Explicit Brazilian date dd/mm or dd/mm/yyyy
  const dateMatch = text.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (dateMatch?.[1] && dateMatch[2]) {
    const day = Number.parseInt(dateMatch[1], 10);
    const month = Number.parseInt(dateMatch[2], 10);
    let year = now.getUTCFullYear();
    if (dateMatch[3]) {
      const parsedYear = Number.parseInt(dateMatch[3], 10);
      year = parsedYear < 100 ? 2000 + parsedYear : parsedYear;
    }
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const candidate = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
      if (!Number.isNaN(candidate.getTime())) {
        return candidate.toISOString();
      }
    }
  }

  return target.toISOString();
}

function matchAccountDeterministic(
  normalized: string,
  userAccounts: readonly UserAccountOption[],
  defaultAccountId?: string | null,
): string | null {
  for (const acc of userAccounts) {
    const accName = normalizeDescription(acc.name);
    if (accName.length >= 3 && normalized.includes(accName)) {
      return acc.id;
    }
  }

  if (/\b(credito|cartao|fatura)\b/.test(normalized)) {
    const card = userAccounts.find((a) => a.type === 'credit_card');
    if (card) return card.id;
  }
  if (/\b(dinheiro|especie)\b/.test(normalized)) {
    const cash = userAccounts.find((a) => a.type === 'cash');
    if (cash) return cash.id;
  }
  if (/\b(pix|debito|conta corrente)\b/.test(normalized)) {
    const checking = userAccounts.find((a) => a.type === 'checking');
    if (checking) return checking.id;
  }

  return defaultAccountId ?? userAccounts[0]?.id ?? null;
}

function cleanDescriptionDeterministic(text: string): {
  description: string;
  merchantName: string | null;
} {
  let cleaned = text
    .replace(/\b(?:r\$\s*)?\d{1,3}(?:\.\d{3})+,\d{1,2}\b/gi, ' ')
    .replace(/\b(?:r\$\s*)?\d+[.,]\d{1,2}\b/gi, ' ')
    .replace(/\b(?:r\$\s*)?\d+\s*(?:reais|real|conto|contos|pila|brl)\b/gi, ' ')
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, ' ')
    .replace(
      /\b(paguei|gastei|comprei|recebi|transferi|hoje|ontem|anteontem|no credito|na funcao credito|no debito|no pix|via pix|em dinheiro|no cartao|com cartao)\b/gi,
      ' ',
    )
    .replace(/\b(?:de|da|do|na|no|em|para|pro|pra|com|um|uma)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length < 2) {
    cleaned = text.trim().slice(0, 120);
  }

  // Capitalize first letter cleanly
  const formatted = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  const merchantName = formatted.length <= 60 ? formatted : formatted.slice(0, 60).trim();

  return {
    description: formatted.slice(0, 200),
    merchantName: merchantName || null,
  };
}

function parseTextDeterministic(
  safeText: string,
  userAccounts: readonly UserAccountOption[],
  defaultAccountId: string | null | undefined,
  now: Date,
): ExtractedFields {
  const normalized = normalizeDescription(safeText);
  const amountCents = extractAmountCentsDeterministic(safeText);
  const type = detectTransactionTypeDeterministic(normalized);
  const occurredAt = extractOccurredAtDeterministic(safeText, now);
  const accountId = matchAccountDeterministic(normalized, userAccounts, defaultAccountId);
  const { description, merchantName } = cleanDescriptionDeterministic(safeText);

  const parserConfidence = amountCents > 0 ? 0.9 : 0.45;

  return {
    amountCents,
    type,
    occurredAt,
    description,
    merchantName,
    accountId,
    parserConfidence,
  };
}

async function parseTextWithLlm(
  safeText: string,
  userAccounts: readonly UserAccountOption[],
  defaultAccountId: string | null | undefined,
  now: Date,
): Promise<ExtractedFields> {
  const config = resolveLlmConfig();
  if (config.isMock || !config.apiKey || !aiCircuitBreaker.canExecute('fast')) {
    return parseTextDeterministic(safeText, userAccounts, defaultAccountId, now);
  }

  const validAccountIds = new Set(userAccounts.map((a) => a.id));
  const accountSummary = userAccounts.map((a) => `- ${a.id}: ${a.name} (${a.type})`).join('\n');

  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.1,
        max_tokens: 512,
        messages: [
          {
            role: 'system',
            content:
              'Você extrai dados estruturados de lançamentos financeiros em português (pt-BR) para o fin4ncy. Retorne estritamente JSON válido. Nunca faça cálculos complexos — extraia o valor bruto (ex.: "89,90").',
          },
          {
            role: 'user',
            content: [
              `Data de referência (UTC): ${now.toISOString()}`,
              `Texto do usuário: "${safeText}"`,
              accountSummary ? `Contas disponíveis:\n${accountSummary}` : 'Contas disponíveis: nenhuma',
            ].join('\n'),
          },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'transaction_text_parse',
            strict: true,
            schema: {
              type: 'object',
              additionalProperties: false,
              required: [
                'raw_amount',
                'type',
                'relative_days_offset',
                'iso_date',
                'merchant_name',
                'description',
                'matched_account_id',
                'confidence',
              ],
              properties: {
                raw_amount: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }] },
                type: { type: 'string', enum: ['expense', 'income', 'transfer'] },
                relative_days_offset: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
                iso_date: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                merchant_name: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                description: { type: 'string' },
                matched_account_id: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                confidence: { type: 'number', minimum: 0, maximum: 1 },
              },
            },
          },
        },
      }),
      signal: AbortSignal.timeout(6000),
    });

    if (!response.ok) {
      aiCircuitBreaker.recordFailure('fast');
      return parseTextDeterministic(safeText, userAccounts, defaultAccountId, now);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = payload.choices?.[0]?.message?.content;
    if (!rawContent) {
      aiCircuitBreaker.recordFailure('fast');
      return parseTextDeterministic(safeText, userAccounts, defaultAccountId, now);
    }

    const parsed = llmParseSchema.safeParse(JSON.parse(rawContent));
    if (!parsed.success) {
      aiCircuitBreaker.recordFailure('fast');
      return parseTextDeterministic(safeText, userAccounts, defaultAccountId, now);
    }

    aiCircuitBreaker.recordSuccess('fast');

    let amountCents = 0;
    if (parsed.data.raw_amount !== null) {
      try {
        amountCents = parseDecimalToCents(String(parsed.data.raw_amount));
      } catch {
        amountCents = extractAmountCentsDeterministic(safeText);
      }
    }

    let occurredAt = now.toISOString();
    if (typeof parsed.data.relative_days_offset === 'number') {
      const target = new Date(now.getTime());
      target.setUTCDate(target.getUTCDate() + parsed.data.relative_days_offset);
      occurredAt = target.toISOString();
    } else if (parsed.data.iso_date) {
      const candidate = new Date(parsed.data.iso_date);
      if (!Number.isNaN(candidate.getTime())) {
        occurredAt = candidate.toISOString();
      }
    }

    const accountId =
      parsed.data.matched_account_id && validAccountIds.has(parsed.data.matched_account_id)
        ? parsed.data.matched_account_id
        : matchAccountDeterministic(normalizeDescription(safeText), userAccounts, defaultAccountId);

    return {
      amountCents,
      type: parsed.data.type,
      occurredAt,
      description: parsed.data.description,
      merchantName: parsed.data.merchant_name,
      accountId,
      parserConfidence: Number(parsed.data.confidence.toFixed(3)),
    };
  } catch {
    aiCircuitBreaker.recordFailure('fast');
    return parseTextDeterministic(safeText, userAccounts, defaultAccountId, now);
  }
}

/**
 * Parses free-form pt-BR natural language (e.g., "paguei 89,90 na farmácia no crédito ontem")
 * into a validated `TransactionDraft`, running PII redaction and the hybrid categorization pipeline.
 */
export async function parseTransactionText(
  db: DbExecutor,
  input: ParseTransactionTextInput,
): Promise<TransactionDraft> {
  const safeText = redactPii(input.text.trim());
  const now = input.now ?? new Date();
  const execDb = <T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> =>
    input.runDb ? input.runDb(fn) : fn(db);

  let userAccounts: UserAccountOption[] = [];
  try {
    userAccounts = await execDb((tx) =>
      tx
        .select({
          id: accounts.id,
          name: accounts.name,
          type: accounts.type,
        })
        .from(accounts)
        .where(
          and(
            eq(accounts.userId, input.userId),
            eq(accounts.isArchived, false),
            isNull(accounts.deletedAt),
          ),
        ),
    );
  } catch {
    userAccounts = [];
  }

  // External LLM call strictly outside any DB transaction
  const extracted = await parseTextWithLlm(
    safeText,
    userAccounts,
    input.defaultAccountId,
    now,
  );

  const categorization =
    extracted.amountCents > 0
      ? await categorizeTransaction(db, {
          userId: input.userId,
          description: extracted.description,
          merchantName: extracted.merchantName,
          amountCents: extracted.amountCents,
          type: extracted.type,
          accountId: extracted.accountId,
          runDb: input.runDb,
        })
      : {
          categoryId: null,
          confidenceScore: 0,
          categorizationSource: 'uncategorized' as const,
          needsReview: true,
          rationale: 'Valor monetário não identificado no texto.',
        };

  const uncertainFields: string[] = [];
  if (extracted.amountCents <= 0) {
    uncertainFields.push('amount_cents');
  }
  if (!extracted.accountId) {
    uncertainFields.push('account_id');
  }
  if (extracted.type !== 'transfer' && (!categorization.categoryId || categorization.needsReview)) {
    uncertainFields.push('category_id');
  }

  const overallConfidence =
    extracted.amountCents <= 0
      ? 0.3
      : extracted.type === 'transfer'
        ? extracted.parserConfidence
        : Number(
            Math.min(extracted.parserConfidence, categorization.confidenceScore || 0.5).toFixed(3),
          );

  return {
    description: extracted.description,
    merchant_name: extracted.merchantName,
    amount_cents: extracted.amountCents,
    currency: DEFAULT_CURRENCY,
    type: extracted.type,
    occurred_at: extracted.occurredAt,
    account_id: extracted.accountId,
    category_id: categorization.categoryId,
    confidence_score: categorization.confidenceScore,
    categorization_source: categorization.categorizationSource,
    overall_confidence: overallConfidence,
    uncertain_fields: uncertainFields,
    rationale: categorization.rationale,
    raw_input: safeText,
  };
}

/**
 * Transcribes short mobile audio (WebM/Opus, M4A, MP3, WAV) to pt-BR text via
 * OpenAI-compatible STT when `OPENAI_API_KEY` is configured and not in mock mode,
 * or returns a deterministic mock transcription in dev/test.
 */
export async function transcribeAudio(
  input: TranscribeAudioInput,
): Promise<TranscribeAudioResult> {
  const isExplicitMock = process.env.AI_MOCK_MODE === 'true';

  if (isExplicitMock) {
    // Allow tests to pass UTF-8 bytes prefixed with "mock:" for deterministic assertions
    const preview = Buffer.from(input.bytes.slice(0, 256)).toString('utf8');
    if (preview.startsWith('mock:')) {
      return {
        text: preview.slice(5).trim() || 'Paguei 45,90 no iFood hoje',
        provider: 'mock',
      };
    }
    return {
      text: 'Paguei 45,90 no iFood hoje',
      provider: 'mock',
    };
  }

  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('Audio transcription provider not configured (OPENAI_API_KEY missing).');
  }

  if (!aiCircuitBreaker.canExecute('fast')) {
    throw new Error('Audio transcription circuit breaker is open.');
  }

  const baseUrl = (process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, '');

  let response: Response;
  try {
    const form = new FormData();
    const blob = new Blob([Buffer.from(input.bytes)], {
      type: input.mimeType || 'audio/webm',
    });
    form.append('file', blob, input.filename ?? 'voice-note.webm');
    form.append('model', process.env.OPENAI_STT_MODEL ?? 'whisper-1');
    form.append('language', 'pt');

    response = await fetch(`${baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    aiCircuitBreaker.recordFailure('fast');
    throw err instanceof Error ? err : new Error('Audio transcription request failed.');
  }

  if (!response.ok) {
    aiCircuitBreaker.recordFailure('fast');
    throw new Error(`Audio transcription provider failed with HTTP ${response.status}.`);
  }

  const payload = (await response.json()) as { text?: string };
  const text = payload.text?.trim();
  if (!text) {
    aiCircuitBreaker.recordFailure('fast');
    throw new Error('Audio transcription provider returned an empty transcription.');
  }

  aiCircuitBreaker.recordSuccess('fast');
  return {
    text,
    provider: 'openai',
  };
}
