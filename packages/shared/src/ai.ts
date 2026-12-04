import type { CategorizationSource, TransactionType } from './enums.js';
import type { CurrencyCode } from './money.js';

/**
 * Multimodal / natural-language parsed transaction candidate awaiting user confirmation.
 */
export interface TransactionDraft {
  description: string;
  merchant_name?: string | null;
  amount_cents: number;
  currency: CurrencyCode;
  type: TransactionType;
  occurred_at: string; // ISO 8601 timestamp
  account_id?: string | null;
  category_id?: string | null;
  confidence_score?: number | null;
  categorization_source?: CategorizationSource;
  overall_confidence: number;
  uncertain_fields: string[];
  rationale?: string;
  raw_input?: string;
}

/**
 * Grounded citation referencing a real user transaction (UUIDv7) in Copilot responses.
 */
export interface CopilotCitation {
  transaction_id: string;
  description: string;
  amount_cents: number;
  occurred_at: string;
  category_name?: string;
}

/**
 * Standardized Server-Sent Events emitted by POST /api/v1/ai/conversations/:id/messages.
 */
export type CopilotSseEvent =
  | {
      event: 'tool_call';
      data: {
        id?: string;
        name: string;
        arguments?: Record<string, unknown>;
      };
    }
  | {
      event: 'tool_result';
      data: {
        id?: string;
        name: string;
        summary?: string;
        ok?: boolean;
      };
    }
  | {
      event: 'token';
      data: {
        delta: string;
      };
    }
  | {
      event: 'citations';
      data: {
        citations: CopilotCitation[];
      };
    }
  | {
      event: 'done';
      data: {
        message_id: string;
        conversation_id: string;
        model?: string;
        prompt_tokens?: number;
        completion_tokens?: number;
      };
    }
  | {
      event: 'error';
      data: {
        code: string;
        message: string;
        retryable?: boolean;
      };
    };
