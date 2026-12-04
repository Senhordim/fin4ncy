import {
  normalizeDescription,
  type RuleMatchField,
  type RuleMatchOperator,
  type TransactionType,
} from '@fin4ncy/shared';

export interface DeterministicRule {
  id: string;
  name: string;
  categoryId: string;
  matchField: RuleMatchField;
  matchOperator: RuleMatchOperator;
  matchValue: string;
  transactionType?: 'expense' | 'income' | null;
  minAmountCents?: number | null;
  maxAmountCents?: number | null;
  accountId?: string | null;
  priority: number;
  isActive: boolean;
  deletedAt?: Date | null;
}

export interface RuleMatchInput {
  description: string;
  merchantName?: string | null;
  amountCents: number;
  type: TransactionType;
  accountId?: string | null;
}

const MAX_REGEX_LENGTH = 200;
const MAX_REGEX_INPUT_LENGTH = 512;

function evaluateOperator(
  rawTarget: string,
  operator: RuleMatchOperator,
  matchValue: string,
): boolean {
  if (!rawTarget || !matchValue) {
    return false;
  }

  if (operator === 'regex') {
    if (matchValue.length > MAX_REGEX_LENGTH) {
      return false;
    }
    try {
      const regex = new RegExp(matchValue, 'i');
      return regex.test(rawTarget.slice(0, MAX_REGEX_INPUT_LENGTH));
    } catch {
      return false;
    }
  }

  const normalizedTarget = normalizeDescription(rawTarget);
  const normalizedPattern = normalizeDescription(matchValue);
  if (!normalizedTarget || !normalizedPattern) {
    return false;
  }

  switch (operator) {
    case 'equals':
      return normalizedTarget === normalizedPattern;
    case 'contains':
      return normalizedTarget.includes(normalizedPattern);
    case 'starts_with':
      return normalizedTarget.startsWith(normalizedPattern);
    default:
      return false;
  }
}

function getTargetValues(field: RuleMatchField, input: RuleMatchInput): string[] {
  switch (field) {
    case 'description':
      return [input.description];
    case 'merchant_name':
      return input.merchantName ? [input.merchantName] : [];
    case 'any':
      return input.merchantName ? [input.merchantName, input.description] : [input.description];
    default:
      return [input.description];
  }
}

/**
 * Layer 1 deterministic categorization engine (< 5 ms, $0 cost).
 * Evaluates active rules ordered by ascending `priority` (lower number wins).
 */
export function matchDeterministicRule<T extends DeterministicRule>(
  rules: readonly T[],
  input: RuleMatchInput,
): T | null {
  if (input.type === 'transfer' || rules.length === 0) {
    return null;
  }

  const activeRules = rules
    .filter((rule) => rule.isActive && !rule.deletedAt)
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  for (const rule of activeRules) {
    if (rule.transactionType && rule.transactionType !== input.type) {
      continue;
    }
    if (rule.accountId && input.accountId && rule.accountId !== input.accountId) {
      continue;
    }
    if (rule.minAmountCents != null && input.amountCents < rule.minAmountCents) {
      continue;
    }
    if (rule.maxAmountCents != null && input.amountCents > rule.maxAmountCents) {
      continue;
    }

    const targets = getTargetValues(rule.matchField, input);
    const matched = targets.some((target) =>
      evaluateOperator(target, rule.matchOperator, rule.matchValue),
    );

    if (matched) {
      return rule;
    }
  }

  return null;
}
