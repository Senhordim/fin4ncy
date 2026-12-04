export interface ScaledDimensions {
  width: number;
  height: number;
  scaled: boolean;
}

/**
 * Calcula dimensões proporcionais limitando o maior lado a `maxDimension` px.
 */
export function computeScaledDimensions(
  width: number,
  height: number,
  maxDimension: number = 1600
): ScaledDimensions {
  if (width <= 0 || height <= 0) {
    return { width: 0, height: 0, scaled: false };
  }
  const longest = Math.max(width, height);
  if (longest <= maxDimension) {
    return { width, height, scaled: false };
  }
  const ratio = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
    scaled: true
  };
}

export interface CompressedReceiptResult {
  blob: Blob;
  originalBytes: number;
  compressedBytes: number;
  width: number;
  height: number;
  mimeType: string;
}

/**
 * Comprime uma foto de recibo/nota fiscal para WebP no cliente via <canvas>
 * para economizar banda móvel antes do upload em POST /api/v1/imports/receipts.
 */
export async function compressImageToWebp(
  file: File,
  options: { maxDimension?: number; quality?: number } = {}
): Promise<CompressedReceiptResult> {
  const maxDimension = options.maxDimension ?? 1600;
  const quality = options.quality ?? 0.82;

  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return {
      blob: file,
      originalBytes: file.size,
      compressedBytes: file.size,
      width: 0,
      height: 0,
      mimeType: file.type || 'image/jpeg'
    };
  }

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Falha ao carregar imagem para compressão'));
        el.src = objectUrl;
      });

      const dims = computeScaledDimensions(img.naturalWidth, img.naturalHeight, maxDimension);
      const canvas = document.createElement('canvas');
      canvas.width = dims.width;
      canvas.height = dims.height;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return {
          blob: file,
          originalBytes: file.size,
          compressedBytes: file.size,
          width: img.naturalWidth,
          height: img.naturalHeight,
          mimeType: file.type || 'image/jpeg'
        };
      }

      ctx.drawImage(img, 0, 0, dims.width, dims.height);

      const webpBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/webp', quality)
      );

      if (webpBlob && webpBlob.size > 0 && webpBlob.size < file.size) {
        return {
          blob: webpBlob,
          originalBytes: file.size,
          compressedBytes: webpBlob.size,
          width: dims.width,
          height: dims.height,
          mimeType: webpBlob.type || 'image/webp'
        };
      }

      return {
        blob: file,
        originalBytes: file.size,
        compressedBytes: file.size,
        width: dims.width,
        height: dims.height,
        mimeType: file.type || 'image/jpeg'
      };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    return {
      blob: file,
      originalBytes: file.size,
      compressedBytes: file.size,
      width: 0,
      height: 0,
      mimeType: file.type || 'image/jpeg'
    };
  }
}
