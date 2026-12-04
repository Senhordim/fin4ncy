import { serve } from '@hono/node-server';
import { createDb } from '@fin4ncy/db';
import { createApp } from './app.js';
import { getEnv } from './config/env.js';

export function startServer() {
  const env = getEnv();
  const dbConn = createDb(env.DATABASE_URL);
  const app = createApp({ db: dbConn.db });

  const server = serve(
    {
      fetch: app.fetch,
      hostname: env.HOST,
      port: env.PORT,
    },
    (info) => {
      console.log(`[fin4ncy-api] Listening on http://${info.address}:${info.port} (${env.NODE_ENV})`);
    },
  );

  const shutdown = async (signal: string) => {
    console.log(`[fin4ncy-api] Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      try {
        await dbConn.close();
      } finally {
        process.exit(0);
      }
    });
    setTimeout(() => process.exit(1), 15_000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  return server;
}

// Start immediately when invoked directly as entrypoint
startServer();
