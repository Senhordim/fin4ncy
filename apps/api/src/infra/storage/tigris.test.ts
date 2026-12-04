import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_RECEIPT_SIZE_BYTES,
  ReceiptValidationError,
  buildSigV4Headers,
  deleteReceiptObject,
  detectReceiptMimeType,
  readReceiptObject,
  uploadReceiptObject
} from './tigris.js';

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50
]);

describe('Tigris receipt storage', () => {
  let tmpDir: string;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'fin4ncy-tigris-test-'));
    process.env.LOCAL_STORAGE_DIR = tmpDir;
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    delete process.env.BUCKET_NAME;
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('detects JPEG, PNG, and WebP magic bytes and rejects unknown payloads', () => {
    expect(detectReceiptMimeType(JPEG_BYTES)).toBe('image/jpeg');
    expect(detectReceiptMimeType(PNG_BYTES)).toBe('image/png');
    expect(detectReceiptMimeType(WEBP_BYTES)).toBe('image/webp');
    expect(detectReceiptMimeType(new TextEncoder().encode('%PDF-1.7'))).toBeNull();
  });

  it('uploads, reads, and deletes receipt objects in local fallback mode', async () => {
    const uploaded = await uploadReceiptObject({
      userId: '0195a000-0000-7000-8000-000000000001',
      importJobId: '0195a000-0000-7000-8000-000000000002',
      mimeType: 'image/webp',
      bytes: WEBP_BYTES
    });

    expect(uploaded.storage).toBe('local');
    expect(uploaded.sizeBytes).toBe(WEBP_BYTES.byteLength);
    expect(uploaded.key).toBe(
      'tmp/receipts/0195a000-0000-7000-8000-000000000001/0195a000-0000-7000-8000-000000000002.webp'
    );

    const readBack = await readReceiptObject(uploaded.key);
    expect(readBack).not.toBeNull();
    expect(Array.from(readBack!)).toEqual(Array.from(WEBP_BYTES));

    await deleteReceiptObject(uploaded.key);
    expect(await readReceiptObject(uploaded.key)).toBeNull();
  });

  it('rejects files over 10 MB with 413 ReceiptValidationError', async () => {
    const oversized = new Uint8Array(MAX_RECEIPT_SIZE_BYTES + 1);
    oversized.set(JPEG_BYTES, 0);

    await expect(
      uploadReceiptObject({
        userId: 'user-1',
        importJobId: 'job-1',
        mimeType: 'image/jpeg',
        bytes: oversized
      })
    ).rejects.toMatchObject({
      name: 'ReceiptValidationError',
      code: 'RECEIPT_TOO_LARGE',
      status: 413
    });
  });

  it('rejects spoofed MIME types and invalid magic bytes with 422', async () => {
    await expect(
      uploadReceiptObject({
        userId: 'user-1',
        importJobId: 'job-2',
        mimeType: 'image/jpeg',
        bytes: new TextEncoder().encode('not-an-image')
      })
    ).rejects.toBeInstanceOf(ReceiptValidationError);

    await expect(
      uploadReceiptObject({
        userId: 'user-1',
        importJobId: 'job-3',
        mimeType: 'image/png',
        bytes: JPEG_BYTES
      })
    ).rejects.toMatchObject({
      code: 'INVALID_RECEIPT_FILE',
      status: 422
    });
  });

  it('builds valid AWS SigV4 authorization headers for Tigris S3 requests', () => {
    const { url, headers } = buildSigV4Headers({
      method: 'PUT',
      config: {
        endpoint: 'https://fly.storage.tigris.dev',
        region: 'auto',
        accessKeyId: 'tid_test_key',
        secretAccessKey: 'tsec_test_secret',
        bucket: 'fin4ncy-uploads'
      },
      key: 'tmp/receipts/u1/j1.jpg',
      body: JPEG_BYTES,
      contentType: 'image/jpeg',
      now: new Date('2026-12-03T12:00:00.000Z')
    });

    expect(url).toBe('https://fly.storage.tigris.dev/fin4ncy-uploads/tmp/receipts/u1/j1.jpg');
    expect(headers['x-amz-date']).toBe('20261203T120000Z');
    expect(headers['x-amz-content-sha256']).toMatch(/^[a-f0-9]{64}$/);
    expect(headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=tid_test_key\/20261203\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/
    );
  });
});
