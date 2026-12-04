import { Queue, type ConnectionOptions } from 'bullmq';

export const AI_EMBEDDINGS_QUEUE = 'ai-embeddings';
export const RECEIPT_OCR_QUEUE = 'receipt-ocr';

export interface EmbeddingJobPayload {
  userId: string;
  feedbackEventId: string;
  text: string;
}

export interface ReceiptOcrJobPayload {
  userId: string;
  importJobId: string;
  fileKey: string;
  fileMime: string;
  qrCodeText?: string | null;
}

let embeddingsQueue: Queue<EmbeddingJobPayload> | null = null;
let receiptOcrQueue: Queue<ReceiptOcrJobPayload> | null = null;

/**
 * Parses `REDIS_URL` (or `REDIS_HOST`/`REDIS_PORT`) into BullMQ `ConnectionOptions`
 * with `maxRetriesPerRequest: null` (required by BullMQ).
 */
export function resolveRedisConnection(): ConnectionOptions | null {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (redisUrl) {
    try {
      const parsed = new URL(redisUrl);
      const isTls = parsed.protocol === 'rediss:';
      return {
        host: parsed.hostname || '127.0.0.1',
        port: parsed.port ? Number(parsed.port) : 6379,
        ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
        ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
        ...(isTls ? { tls: {} } : {}),
        maxRetriesPerRequest: null,
      };
    } catch {
      return null;
    }
  }

  const redisHost = process.env.REDIS_HOST?.trim();
  if (redisHost) {
    const rawPort = process.env.REDIS_PORT?.trim();
    const port = rawPort ? Number(rawPort) : 6379;
    const password = process.env.REDIS_PASSWORD?.trim();
    return {
      host: redisHost,
      port: Number.isFinite(port) && port > 0 ? port : 6379,
      ...(password ? { password } : {}),
      maxRetriesPerRequest: null,
    };
  }

  return null;
}

function getEmbeddingsQueue(): Queue<EmbeddingJobPayload> | null {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
    return null;
  }

  const connection = resolveRedisConnection();
  if (!connection) {
    return null;
  }

  if (!embeddingsQueue) {
    embeddingsQueue = new Queue<EmbeddingJobPayload>(AI_EMBEDDINGS_QUEUE, {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
        removeOnComplete: 1000,
        removeOnFail: 500,
      },
    });
  }

  return embeddingsQueue;
}

/**
 * Enqueues an asynchronous job to generate and persist the pgvector embedding
 * for an `ai_feedback_events` record. Safe no-op when `REDIS_URL` is unset or in tests.
 */
export async function enqueueEmbeddingJob(payload: EmbeddingJobPayload): Promise<void> {
  const queue = getEmbeddingsQueue();
  if (!queue) {
    return;
  }

  await queue.add('generate-embedding', payload, {
    jobId: `embed-${payload.feedbackEventId}`,
  });
}

function getReceiptOcrQueue(): Queue<ReceiptOcrJobPayload> | null {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
    return null;
  }

  const connection = resolveRedisConnection();
  if (!connection) {
    return null;
  }

  if (!receiptOcrQueue) {
    receiptOcrQueue = new Queue<ReceiptOcrJobPayload>(RECEIPT_OCR_QUEUE, {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
        removeOnComplete: 1000,
        removeOnFail: 500,
      },
    });
  }

  return receiptOcrQueue;
}

/**
 * Enqueues an asynchronous job to extract transaction drafts from an uploaded receipt
 * stored in Tigris/local storage. Safe no-op when `REDIS_URL` is unset or in tests.
 */
export async function enqueueReceiptOcrJob(payload: ReceiptOcrJobPayload): Promise<void> {
  const queue = getReceiptOcrQueue();
  if (!queue) {
    return;
  }

  await queue.add('extract-receipt', payload, {
    jobId: `receipt-ocr-${payload.importJobId}`,
  });
}

export async function closeQueues(): Promise<void> {
  if (embeddingsQueue) {
    await embeddingsQueue.close();
    embeddingsQueue = null;
  }
  if (receiptOcrQueue) {
    await receiptOcrQueue.close();
    receiptOcrQueue = null;
  }
}
