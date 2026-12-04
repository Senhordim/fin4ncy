import { pathToFileURL } from 'node:url';
import { Worker, type Job } from 'bullmq';
import { aiFeedbackEvents, and, createDb, eq, withUserContext } from '@fin4ncy/db';
import { generateEmbedding } from '../modules/ai/semantic-memory.js';
import {
  AI_EMBEDDINGS_QUEUE,
  resolveRedisConnection,
  type EmbeddingJobPayload,
} from './queues.js';

export interface StartedWorker {
  worker: Worker<EmbeddingJobPayload>;
  shutdown: () => Promise<void>;
}

/**
 * Starts the BullMQ worker for `ai-embeddings`, generating vectors and persisting
 * them into `ai_feedback_events.embedding` under strict RLS `withUserContext`.
 */
export function startWorker(): StartedWorker {
  const connection = resolveRedisConnection() ?? {
    host: process.env.REDIS_HOST ?? '127.0.0.1',
    port: Number(process.env.REDIS_PORT ?? '6379'),
    ...(process.env.REDIS_PASSWORD ? { password: process.env.REDIS_PASSWORD } : {}),
    maxRetriesPerRequest: null,
  };

  const dbConn = createDb(process.env.DATABASE_URL);

  const processor = async (job: Job<EmbeddingJobPayload>): Promise<void> => {
    const { userId, feedbackEventId, text } = job.data;
    const { embedding, model } = await generateEmbedding(text);

    await withUserContext(dbConn.db, userId, async (tx) => {
      await tx
        .update(aiFeedbackEvents)
        .set({
          embedding,
          embeddingModel: model,
        })
        .where(
          and(
            eq(aiFeedbackEvents.id, feedbackEventId),
            eq(aiFeedbackEvents.userId, userId),
          ),
        );
    });
  };

  const worker = new Worker<EmbeddingJobPayload>(AI_EMBEDDINGS_QUEUE, processor, {
    connection,
    concurrency: Number(process.env.WORKER_CONCURRENCY ?? '5'),
  });

  worker.on('failed', (job, err) => {
    console.error(
      `[worker:${AI_EMBEDDINGS_QUEUE}] job ${job?.id ?? 'unknown'} failed:`,
      err.message,
    );
  });

  worker.on('error', (err) => {
    console.error(`[worker:${AI_EMBEDDINGS_QUEUE}] worker error:`, err.message);
  });

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    await worker.close();
    await dbConn.close();
  };

  return { worker, shutdown };
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  const { shutdown } = startWorker();
  console.log(`[worker] listening on queue "${AI_EMBEDDINGS_QUEUE}"`);

  const handleSignal = (signal: NodeJS.Signals) => {
    console.log(`[worker] received ${signal}, shutting down gracefully...`);
    void shutdown()
      .then(() => process.exit(0))
      .catch((err: unknown) => {
        console.error('[worker] error during shutdown:', err);
        process.exit(1);
      });
  };

  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('SIGINT', () => handleSignal('SIGINT'));
}
