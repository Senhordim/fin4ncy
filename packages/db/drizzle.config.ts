import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgresql://fin4ncy:fin4ncy@localhost:5432/fin4ncy',
  },
  strict: true,
  verbose: true,
});
