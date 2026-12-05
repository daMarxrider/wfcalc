/**
 * The image cache behind /card/ and /img/ (src/server.ts): an image is fetched from upstream on
 * first request and served from disk afterwards, which keeps the tool offline once warm.
 */
import type { ServerResponse } from 'node:http';
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

/** Where an image is cached and fetched from on first use. */
export interface ImageSource { root: string; upstream: (file: string) => string; userAgent: string; missing: string }

/** An image from the cache, fetched and cached on first request (which keeps the tool offline afterwards). */
export async function serveImage(res: ServerResponse, file: string, source: ImageSource): Promise<void> {
  await mkdir(source.root, { recursive: true });
  const cached = join(source.root, file);
  let bytes: Buffer;
  try {
    bytes = await readFile(cached);
  } catch {
    const upstream = await fetch(source.upstream(file), { headers: { 'user-agent': source.userAgent } });
    // An error or rate-limit page sent with 200 is not an image: caching it would serve it for 30 days (#91).
    if (!upstream.ok || !(upstream.headers.get('content-type') ?? '').startsWith('image/')) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end(source.missing);
      return;
    }
    bytes = Buffer.from(await upstream.arrayBuffer());
    await writeAtomically(cached, bytes);
  }
  res.writeHead(200, {
    'content-type': file.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg',
    'cache-control': 'public, max-age=2592000',
  });
  res.end(bytes);
}

/**
 * Writes to a temporary file next to `path`, then renames it into place, so a concurrent request
 * never reads a half-written image (#91). Each writer has its own temporary name.
 */
async function writeAtomically(path: string, bytes: Buffer): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
