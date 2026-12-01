// Stores service photos in Vercel Blob. Checks the real file type from its bytes
// (not the name or the browser's claim) and limits the size.
import { put, del, get } from '@vercel/blob';
import crypto from 'crypto';
import { Readable } from 'stream';
import type { Response } from 'express';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB

export class ImageUploadError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Detects JPEG / PNG / WebP from the file's first bytes. */
export const sniffImageType = (buf: Buffer): 'jpg' | 'png' | 'webp' | null => {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
};

const CONTENT_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;

// Either a read-write token, or a connected Blob store (BLOB_STORE_ID), which signs in
// with Vercel's built-in OIDC token when running on Vercel.
export const imagesConfigured = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);

// A Blob store is either public (files served straight from Blob) or private (files
// served through this API at /api/images/...). Set BLOB_ACCESS=private for a private store.
const isPrivateStore = () => process.env.BLOB_ACCESS === 'private';
const PROXY_PREFIX = '/api/images/';
// Only paths this service creates can be read back: listings/<id>/<uuid>.<ext>
const SAFE_PATH = /^listings\/[0-9a-f]{24}\/[0-9a-f-]{36}\.(jpg|png|webp)$/;

/**
 * Stores a photo and returns the URL to show it at. `apiBase` is this API's public
 * origin (e.g. https://home-hero-api.vercel.app), used for private stores.
 */
export const uploadImage = async (
  file: { buffer: Buffer; size: number } | undefined,
  folder: string,
  apiBase = '',
): Promise<string> => {
  if (!imagesConfigured()) {
    throw new ImageUploadError(503, 'UPLOADS_NOT_CONFIGURED', 'Photo uploads are not set up yet.');
  }
  if (!file) throw new ImageUploadError(400, 'NO_FILE', 'Choose a photo to upload.');
  if (file.size > MAX_IMAGE_BYTES) throw new ImageUploadError(413, 'TOO_LARGE', 'Photos must be 2 MB or smaller.');
  const type = sniffImageType(file.buffer);
  if (!type) throw new ImageUploadError(415, 'BAD_TYPE', 'Only JPG, PNG or WebP photos are allowed.');

  // Random file name: never trust or reuse the uploaded name.
  const name = `${folder}/${crypto.randomUUID()}.${type}`;
  if (isPrivateStore()) {
    await put(name, file.buffer, { access: 'private', contentType: CONTENT_TYPES[type] });
    return `${apiBase}${PROXY_PREFIX}${name}`;
  }
  const blob = await put(name, file.buffer, { access: 'public', contentType: CONTENT_TYPES[type] });
  return blob.url;
};

export const deleteImage = async (url: string) => {
  if (!imagesConfigured() || !url) return;
  const proxied = url.indexOf(PROXY_PREFIX);
  await del(proxied >= 0 ? url.slice(proxied + PROXY_PREFIX.length) : url);
};

/** GET /api/images/<path>: streams a photo from a private store. */
export const serveImage = async (pathname: string, res: Response): Promise<void> => {
  if (!imagesConfigured() || !SAFE_PATH.test(pathname)) {
    res.status(404).end();
    return;
  }
  const result = await get(pathname, { access: 'private' }).catch(() => null);
  if (!result || result.statusCode !== 200 || !result.stream) {
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', result.blob.contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // File names are random and never reused. Cached for a day, so a removed photo
  // stops being served by the CDN within 24 hours.
  res.setHeader('Cache-Control', 'public, max-age=86400');
  Readable.fromWeb(result.stream as any).pipe(res);
};
