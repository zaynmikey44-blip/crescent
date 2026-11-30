import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const CACHE_DIR = path.resolve(process.cwd(), 'data', '.img-cache');
const MAX_MEMORY_ENTRIES = 80;
const ALLOWED_WIDTHS = [320, 480, 640, 800, 960, 1200] as const;

export type ImageTargetFormat = 'avif' | 'webp' | 'jpeg' | 'png';

interface CachedVariant {
  mimeType: string;
  buffer: Buffer;
}

const memoryCache = new Map<string, CachedVariant>();
const inflightTransforms = new Map<string, Promise<CachedVariant | null>>();

function getCached(key: string): CachedVariant | undefined {
  const hit = memoryCache.get(key);
  if (!hit) return undefined;
  memoryCache.delete(key);
  memoryCache.set(key, hit);
  return hit;
}

function setCached(key: string, value: CachedVariant): void {
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  } else if (memoryCache.size >= MAX_MEMORY_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey) memoryCache.delete(oldestKey);
  }
  memoryCache.set(key, value);
}

export function normalizeRequestedWidth(rawWidth: unknown): number | null {
  if (rawWidth === undefined || rawWidth === null || rawWidth === '') return null;
  const parsed = Number(rawWidth);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  for (const w of ALLOWED_WIDTHS) {
    if (parsed <= w) return w;
  }
  return ALLOWED_WIDTHS[ALLOWED_WIDTHS.length - 1];
}

export function negotiateImageFormat(
  acceptHeader: string | undefined,
  explicitFormat: unknown,
  originalMime: string
): ImageTargetFormat {
  const fmt = typeof explicitFormat === 'string' ? explicitFormat.toLowerCase().trim() : '';
  if (fmt === 'avif') return 'avif';
  if (fmt === 'webp') return 'webp';

  const accept = (acceptHeader || '').toLowerCase();
  if (accept.includes('image/avif')) return 'avif';
  if (accept.includes('image/webp')) return 'webp';
  return originalMime === 'image/png' ? 'png' : 'jpeg';
}

function formatToMime(fmt: ImageTargetFormat): string {
  switch (fmt) {
    case 'avif':
      return 'image/avif';
    case 'webp':
      return 'image/webp';
    case 'png':
      return 'image/png';
    default:
      return 'image/jpeg';
  }
}

export async function getOptimizedMediaVariant(options: {
  id: string;
  sourceBuffer: Buffer;
  sourceMime: string;
  targetFormat: ImageTargetFormat;
  width: number | null;
}): Promise<CachedVariant> {
  const { id, sourceBuffer, sourceMime, targetFormat, width } = options;
  const sourceFormat: ImageTargetFormat =
    sourceMime === 'image/png' ? 'png' : sourceMime === 'image/webp' ? 'webp' : 'jpeg';

  // Skip conversion if original already matches format and no resize is requested
  if (!width && targetFormat === sourceFormat) {
    return { mimeType: sourceMime, buffer: sourceBuffer };
  }

  const safeId = id.replace(/[^a-zA-Z0-9_.-]/g, '_');
  const cacheKey = `${safeId}__w${width || 'orig'}.${targetFormat}`;

  const memHit = getCached(cacheKey);
  if (memHit) return memHit;

  const diskPath = path.join(CACHE_DIR, cacheKey);
  try {
    if (fs.existsSync(diskPath)) {
      const buf = await fs.promises.readFile(diskPath);
      if (buf.length > 0) {
        const entry = { mimeType: formatToMime(targetFormat), buffer: buf };
        setCached(cacheKey, entry);
        return entry;
      }
    }
  } catch {
    // ignore disk cache miss
  }

  const existingJob = inflightTransforms.get(cacheKey);
  if (existingJob) {
    const res = await existingJob;
    if (res) return res;
    return { mimeType: sourceMime, buffer: sourceBuffer };
  }

  const job = (async (): Promise<CachedVariant | null> => {
    try {
      const magickInput = `${sourceFormat}:-`;
      const args: string[] = [magickInput, '-auto-orient', '-strip'];
      if (width) {
        args.push('-resize', `${width}x>`);
      }
      if (targetFormat === 'avif') {
        args.push('-quality', '62', 'avif:-');
      } else if (targetFormat === 'webp') {
        args.push('-quality', '84', 'webp:-');
      } else if (targetFormat === 'jpeg') {
        args.push('-quality', '84', '-interlace', 'Plane', 'jpeg:-');
      } else {
        args.push('-define', 'png:compression-level=9', 'png:-');
      }

      const outBuffer = await new Promise<Buffer>((resolve, reject) => {
        const child = execFile(
          'convert',
          args,
          { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 10_000 },
          (err, stdout) => {
            if (err) {
              reject(err);
              return;
            }
            resolve(stdout);
          }
        );
        child.stdin?.end(sourceBuffer);
      });

      if (!outBuffer || outBuffer.length === 0) return null;

      // Only cache & return smaller output when re-encoding without shrinking dimensions
      const chosenBuffer =
        !width && outBuffer.length >= sourceBuffer.length && targetFormat === sourceFormat
          ? sourceBuffer
          : outBuffer;

      const result: CachedVariant = {
        mimeType:
          chosenBuffer === sourceBuffer ? sourceMime : formatToMime(targetFormat),
        buffer: chosenBuffer,
      };
      setCached(cacheKey, result);

      fs.promises
        .mkdir(CACHE_DIR, { recursive: true })
        .then(() => fs.promises.writeFile(diskPath, result.buffer))
        .catch(() => {});

      return result;
    } catch {
      return null;
    } finally {
      inflightTransforms.delete(cacheKey);
    }
  })();

  inflightTransforms.set(cacheKey, job);
  const converted = await job;
  return converted || { mimeType: sourceMime, buffer: sourceBuffer };
}

export async function optimizeUploadedImageBuffer(
  sourceBuffer: Buffer,
  mimeType: string
): Promise<{ buffer: Buffer; mimeType: string; ext: 'webp' | 'png' | 'jpg' }> {
  const sourceFormat =
    mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpeg';
  const fallbackExt: 'webp' | 'png' | 'jpg' =
    sourceFormat === 'png' ? 'png' : sourceFormat === 'webp' ? 'webp' : 'jpg';

  try {
    await execFileAsync('convert', ['-version'], { timeout: 2000 });
    const args = [
      `${sourceFormat}:-`,
      '-auto-orient',
      '-strip',
      '-resize',
      '1400x1400>',
      '-quality',
      '86',
      'webp:-',
    ];
    const webpBuffer = await new Promise<Buffer>((resolve, reject) => {
      const child = execFile(
        'convert',
        args,
        { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 10_000 },
        (err, stdout) => {
          if (err) {
            reject(err);
            return;
          }
          resolve(stdout);
        }
      );
      child.stdin?.end(sourceBuffer);
    });

    if (webpBuffer && webpBuffer.length > 0 && webpBuffer.length < sourceBuffer.length) {
      return { buffer: webpBuffer, mimeType: 'image/webp', ext: 'webp' };
    }
  } catch {
    // fallback safely to original upload bytes
  }

  return { buffer: sourceBuffer, mimeType, ext: fallbackExt };
}
