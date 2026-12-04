import { createHash, createHmac } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MAX_RECEIPT_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
export const DEFAULT_LOCAL_STORAGE_DIR = '/tmp/fin4ncy-uploads';

export type SupportedReceiptMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

export class ReceiptValidationError extends Error {
  public readonly code: 'INVALID_RECEIPT_FILE' | 'RECEIPT_TOO_LARGE';
  public readonly status: 413 | 422;

  constructor(
    message: string,
    code: 'INVALID_RECEIPT_FILE' | 'RECEIPT_TOO_LARGE',
    status: 413 | 422
  ) {
    super(message);
    this.name = 'ReceiptValidationError';
    this.code = code;
    this.status = status;
  }
}

export interface UploadReceiptInput {
  userId: string;
  importJobId: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface UploadReceiptResult {
  key: string;
  sizeBytes: number;
  storage: 'tigris' | 'local';
}

export interface TigrisConfig {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

export function resolveTigrisConfig(
  env: NodeJS.ProcessEnv = process.env
): TigrisConfig | null {
  const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim();
  const bucket = env.BUCKET_NAME?.trim();

  if (!accessKeyId || !secretAccessKey || !bucket) {
    return null;
  }

  return {
    endpoint: (env.AWS_ENDPOINT_URL_S3?.trim() || 'https://fly.storage.tigris.dev').replace(
      /\/+$/,
      ''
    ),
    region: env.AWS_REGION?.trim() || 'auto',
    accessKeyId,
    secretAccessKey,
    bucket
  };
}

export function detectReceiptMimeType(
  bytes: Uint8Array
): SupportedReceiptMimeType | null {
  // JPEG: FF D8 FF
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: "RIFF" + 4 bytes + "WEBP"
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

function normalizeDeclaredMimeType(mimeType: string): string {
  const normalized = mimeType.trim().toLowerCase().split(';')[0]?.trim() ?? '';
  return normalized === 'image/jpg' ? 'image/jpeg' : normalized;
}

function mimeToExtension(mimeType: SupportedReceiptMimeType): string {
  switch (mimeType) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
  }
}

function sanitizeKeySegment(value: string): string {
  const cleaned = value.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleaned) {
    throw new ReceiptValidationError(
      'Invalid identifier for receipt storage key',
      'INVALID_RECEIPT_FILE',
      422
    );
  }
  return cleaned;
}

function getLocalStorageRoot(): string {
  return path.resolve(process.env.LOCAL_STORAGE_DIR?.trim() || DEFAULT_LOCAL_STORAGE_DIR);
}

function resolveSafeLocalPath(key: string): string {
  const root = getLocalStorageRoot();
  const normalizedKey = key.replace(/^\/+/, '');
  const resolved = path.resolve(root, normalizedKey);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new ReceiptValidationError(
      'Invalid storage key path',
      'INVALID_RECEIPT_FILE',
      422
    );
  }
  return resolved;
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function encodeS3PathSegment(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function buildCanonicalUri(bucket: string, key: string): string {
  const encodedBucket = encodeS3PathSegment(bucket);
  const encodedKey = key
    .replace(/^\/+/, '')
    .split('/')
    .map(encodeS3PathSegment)
    .join('/');
  return `/${encodedBucket}/${encodedKey}`;
}

export function buildSigV4Headers(params: {
  method: 'GET' | 'PUT' | 'DELETE';
  config: TigrisConfig;
  key: string;
  body?: Uint8Array;
  contentType?: string;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const { method, config, key, body, contentType } = params;
  const now = params.now ?? new Date();

  const endpointUrl = new URL(config.endpoint);
  const canonicalUri = buildCanonicalUri(config.bucket, key);
  const url = `${endpointUrl.origin}${canonicalUri}`;

  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body ?? '');
  const host = endpointUrl.host;

  const signedHeadersList = ['host', 'x-amz-content-sha256', 'x-amz-date'];
  const canonicalHeaders =
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;

  const canonicalRequest = [
    method,
    canonicalUri,
    '', // empty canonical query string
    canonicalHeaders,
    signedHeadersList.join(';'),
    payloadHash
  ].join('\n');

  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n');

  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, config.region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning)
    .update(stringToSign)
    .digest('hex');

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeadersList.join(';')}, Signature=${signature}`;

  const headers: Record<string, string> = {
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    Authorization: authorization
  };

  if (contentType) {
    headers['Content-Type'] = contentType;
  }

  return { url, headers };
}

export async function uploadReceiptObject(
  input: UploadReceiptInput
): Promise<UploadReceiptResult> {
  const { userId, importJobId, mimeType, bytes } = input;

  if (bytes.byteLength === 0) {
    throw new ReceiptValidationError(
      'Receipt file cannot be empty',
      'INVALID_RECEIPT_FILE',
      422
    );
  }

  if (bytes.byteLength > MAX_RECEIPT_SIZE_BYTES) {
    throw new ReceiptValidationError(
      `Receipt file exceeds maximum allowed size of ${MAX_RECEIPT_SIZE_BYTES} bytes (10 MB)`,
      'RECEIPT_TOO_LARGE',
      413
    );
  }

  const detectedMime = detectReceiptMimeType(bytes);
  if (!detectedMime) {
    throw new ReceiptValidationError(
      'Unsupported file content; magic bytes must match JPEG, PNG, or WebP',
      'INVALID_RECEIPT_FILE',
      422
    );
  }

  const declaredMime = normalizeDeclaredMimeType(mimeType);
  if (declaredMime && declaredMime !== detectedMime) {
    throw new ReceiptValidationError(
      `Declared MIME type (${declaredMime}) does not match detected image format (${detectedMime})`,
      'INVALID_RECEIPT_FILE',
      422
    );
  }

  const ext = mimeToExtension(detectedMime);
  const key = `tmp/receipts/${sanitizeKeySegment(userId)}/${sanitizeKeySegment(importJobId)}.${ext}`;

  const config = resolveTigrisConfig();
  if (!config) {
    const filePath = resolveSafeLocalPath(key);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, bytes);
    return {
      key,
      sizeBytes: bytes.byteLength,
      storage: 'local'
    };
  }

  const { url, headers } = buildSigV4Headers({
    method: 'PUT',
    config,
    key,
    body: bytes,
    contentType: detectedMime
  });

  const response = await fetch(url, {
    method: 'PUT',
    headers,
    body: Buffer.from(bytes)
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(
      `Tigris S3 PUT failed (${response.status}): ${errText.slice(0, 200)}`
    );
  }

  return {
    key,
    sizeBytes: bytes.byteLength,
    storage: 'tigris'
  };
}

export async function readReceiptObject(key: string): Promise<Uint8Array | null> {
  const config = resolveTigrisConfig();
  if (!config) {
    const filePath = resolveSafeLocalPath(key);
    try {
      const buf = await readFile(filePath);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  const { url, headers } = buildSigV4Headers({
    method: 'GET',
    config,
    key
  });

  const response = await fetch(url, {
    method: 'GET',
    headers
  });

  if (response.status === 404) {
    return null;
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(
      `Tigris S3 GET failed (${response.status}): ${errText.slice(0, 200)}`
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  return new Uint8Array(arrayBuffer);
}

export async function deleteReceiptObject(key: string): Promise<void> {
  const config = resolveTigrisConfig();
  if (!config) {
    const filePath = resolveSafeLocalPath(key);
    try {
      await unlink(filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
    return;
  }

  const { url, headers } = buildSigV4Headers({
    method: 'DELETE',
    config,
    key
  });

  const response = await fetch(url, {
    method: 'DELETE',
    headers
  });

  if (!response.ok && response.status !== 404) {
    const errText = await response.text().catch(() => '');
    throw new Error(
      `Tigris S3 DELETE failed (${response.status}): ${errText.slice(0, 200)}`
    );
  }
}
