import { Queue, type ConnectionOptions } from 'bullmq';

export const AI_EMBEDDINGS_QUEUE = 'ai-embeddings';

export interface EmbeddingJobPayload {
  userId: string;
  feedbackEventId: string;
  text: string;
}

let embeddingsQueue: Queue<EmbeddingJobPayload> | null = null;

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

export async function closeQueues(): Promise<void> {
  if (embeddingsQueue) {
    await embeddingsQueue.close();
    embeddingsQueue = null;
  }
}
