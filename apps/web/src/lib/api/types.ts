import type {
  AccountType,
  BudgetPeriodType,
  CategorizationSource,
  CategoryKind,
  EntrySource,
  ProblemDetails,
  RuleMatchField,
  RuleMatchOperator,
  TransactionStatus,
  TransactionType,
  TransferDirection
} from '@fin4ncy/shared';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  default_currency: string;
  ai_confidence_threshold: number;
}

export interface AuthResponse {
  access_token: string;
  user: UserProfile;
}

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  cached_balance_cents: number;
  institution?: string | null;
  color?: string | null;
  is_archived?: boolean;
}

export interface Category {
  id: string;
  name: string;
  kind: CategoryKind;
  parent_id: string | null;
  level: 1 | 2;
  icon: string;
  color: string;
  system_key?: string | null;
}

export interface Tag {
  id: string;
  name: string;
  color?: string | null;
}

export interface Transaction {
  id: string;
  account_id: string;
  category_id: string | null;
  type: TransactionType;
  status: TransactionStatus;
  amount_cents: number;
  signed_amount_cents?: number;
  currency: string;
  description: string;
  merchant_name?: string | null;
  occurred_at: string;
  categorization_source: CategorizationSource;
  confidence_score: number | null;
  needs_review: boolean;
  entry_source?: EntrySource;
  transfer_direction?: TransferDirection | null;
  transfer_group_id?: string | null;
  tags?: Tag[];
  notes?: string | null;
}

export interface CategorizationRule {
  id: string;
  name: string;
  category_id: string;
  match_field: RuleMatchField;
  match_operator: RuleMatchOperator;
  match_value: string;
  priority: number;
  is_active: boolean;
}

export interface SuggestedRule {
  name: string;
  match_field: 'description' | 'merchant_name';
  match_operator: 'contains' | 'equals';
  match_value: string;
  category_id: string;
  occurrences: number;
}

export interface BudgetWithProgress {
  id: string;
  name: string;
  category_id: string | null;
  period_type: BudgetPeriodType;
  limit_cents: number;
  currency: string;
  spent_cents: number;
  remaining_cents: number;
  percentage_used: number;
  alert_threshold_pct?: number;
}

export interface AnalyticsSummary {
  currency: string;
  total_balance_cents: number;
  income_cents: number;
  expense_cents: number;
  net_cents: number;
  needs_review_count: number;
}

export interface CategoryBreakdownItem {
  category_id: string | null;
  category_name: string;
  color: string;
  icon: string;
  total_cents: number;
  percentage: number;
  transaction_count: number;
}

export interface CreateTransactionInput {
  account_id: string;
  destination_account_id?: string | null;
  category_id?: string | null;
  type: TransactionType;
  amount_cents: number;
  currency?: string;
  description: string;
  merchant_name?: string | null;
  occurred_at: string;
  notes?: string | null;
}

export interface RecategorizeResponse {
  transaction: Transaction;
  suggested_rule: SuggestedRule | null;
}

export interface CursorPage<T> {
  data: T[];
  next_cursor: string | null;
}

export type { ProblemDetails };
