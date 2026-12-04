import { pathToFileURL } from 'node:url';
import { Worker, type Job } from 'bullmq';
import { aiFeedbackEvents, and, createDb, eq, importJobs, withUserContext } from '@fin4ncy/db';
import { readReceiptObject } from '../infra/storage/tigris.js';
import { extractReceiptDraft } from '../modules/ai/index.js';
import { generateEmbedding } from '../modules/ai/semantic-memory.js';
import {
  AI_EMBEDDINGS_QUEUE,
  RECEIPT_OCR_QUEUE,
  resolveRedisConnection,
  type EmbeddingJobPayload,
  type ReceiptOcrJobPayload,
} from './queues.js';

export interface StartedWorker {
  worker: Worker<EmbeddingJobPayload>;
  receiptOcrWorker: Worker<ReceiptOcrJobPayload>;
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

  const receiptOcrProcessor = async (job: Job<ReceiptOcrJobPayload>): Promise<void> => {
    const { userId, importJobId, fileKey, fileMime, qrCodeText } = job.data;

    try {
      await withUserContext(dbConn.db, userId, async (tx) => {
        await tx
          .update(importJobs)
          .set({
            status: 'processing',
            updatedAt: new Date(),
          })
          .where(and(eq(importJobs.id, importJobId), eq(importJobs.userId, userId)));
      });

      const bytes = await readReceiptObject(fileKey);
      if (!bytes) {
        await withUserContext(dbConn.db, userId, async (tx) => {
          await tx
            .update(importJobs)
            .set({
              status: 'failed',
              errorMessage: 'Arquivo de recibo não encontrado no armazenamento.',
              updatedAt: new Date(),
            })
            .where(and(eq(importJobs.id, importJobId), eq(importJobs.userId, userId)));
        });
        return;
      }

      await withUserContext(dbConn.db, userId, async (tx) => {
        const drafts = await extractReceiptDraft(tx, {
          userId,
          bytes,
          mimeType: fileMime || 'image/jpeg',
          qrCodeText: qrCodeText ?? null,
        });

        await tx
          .update(importJobs)
          .set({
            status: 'ready_for_review',
            extractedDrafts: drafts,
            errorMessage: null,
            updatedAt: new Date(),
          })
          .where(and(eq(importJobs.id, importJobId), eq(importJobs.userId, userId)));
      });
    } catch (err) {
      const errorMessage =
        err instanceof Error ? err.message.slice(0, 500) : 'Falha ao processar OCR do recibo.';
      try {
        await withUserContext(dbConn.db, userId, async (tx) => {
          await tx
            .update(importJobs)
            .set({
              status: 'failed',
              errorMessage,
              updatedAt: new Date(),
            })
            .where(and(eq(importJobs.id, importJobId), eq(importJobs.userId, userId)));
        });
      } catch (updateErr) {
        console.error(
          `[worker:${RECEIPT_OCR_QUEUE}] failed to mark import_job ${importJobId} as failed:`,
          updateErr,
        );
      }
      throw err;
    }
  };

  const receiptOcrWorker = new Worker<ReceiptOcrJobPayload>(
    RECEIPT_OCR_QUEUE,
    receiptOcrProcessor,
    {
      connection,
      concurrency: Number(process.env.WORKER_CONCURRENCY ?? '5'),
    },
  );

  receiptOcrWorker.on('failed', (job, err) => {
    console.error(
      `[worker:${RECEIPT_OCR_QUEUE}] job ${job?.id ?? 'unknown'} failed:`,
      err.message,
    );
  });

  receiptOcrWorker.on('error', (err) => {
    console.error(`[worker:${RECEIPT_OCR_QUEUE}] worker error:`, err.message);
  });

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    await Promise.all([worker.close(), receiptOcrWorker.close()]);
    await dbConn.close();
  };

  return { worker, receiptOcrWorker, shutdown };
}

export function bootWorker(): StartedWorker {
  const started = startWorker();
  console.log(`[worker] listening on queues "${AI_EMBEDDINGS_QUEUE}", "${RECEIPT_OCR_QUEUE}"`);

  const handleSignal = (signal: NodeJS.Signals) => {
    console.log(`[worker] received ${signal}, shutting down gracefully...`);
    void started
      .shutdown()
      .then(() => process.exit(0))
      .catch((err: unknown) => {
        console.error('[worker] error during shutdown:', err);
        process.exit(1);
      });
  };

  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('SIGINT', () => handleSignal('SIGINT'));

  return started;
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  bootWorker();
}
