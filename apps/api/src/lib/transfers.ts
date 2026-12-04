import { computeSignedAmountCents, generateUuidV7, type TransactionType, type TransferDirection } from '@fin4ncy/shared';
import { unprocessable } from './errors.js';

export interface TransferPairDescriptor {
  transferGroupId: string;
  outTxId: string;
  inTxId: string;
  outSignedDelta: number;
  inSignedDelta: number;
}

export function buildTransferPair(params: {
  sourceAccountId: string;
  destinationAccountId: string;
  amountCents: number;
}): TransferPairDescriptor {
  if (params.sourceAccountId === params.destinationAccountId) {
    throw unprocessable('Transfer source and destination accounts must be different.', [
      { field: 'transfer_account_id', message: 'Cannot transfer to the same account' },
    ]);
  }
  if (!Number.isSafeInteger(params.amountCents) || params.amountCents <= 0) {
    throw unprocessable('Transfer amount_cents must be a positive integer.', [
      { field: 'amount_cents', message: 'Must be a positive integer' },
    ]);
  }

  return {
    transferGroupId: generateUuidV7(),
    outTxId: generateUuidV7(),
    inTxId: generateUuidV7(),
    outSignedDelta: computeSignedAmountCents(params.amountCents, 'transfer', 'out'),
    inSignedDelta: computeSignedAmountCents(params.amountCents, 'transfer', 'in'),
  };
}

export function getSignedDelta(
  type: TransactionType,
  amountCents: number,
  transferDirection?: TransferDirection | null,
): number {
  return computeSignedAmountCents(amountCents, type, transferDirection ?? undefined);
}
