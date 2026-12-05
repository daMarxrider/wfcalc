/**
 * The image cache behind /card/ and /img/ (src/server.ts): an image is fetched from upstream on
 * first request and served from disk afterwards, which keeps the tool offline once warm.
 */
import type { ServerResponse } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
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
    if (!upstream.ok) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end(source.missing);
      return;
    }
    bytes = Buffer.from(await upstream.arrayBuffer());
    await writeFile(cached, bytes);
  }
  res.writeHead(200, {
    'content-type': file.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg',
    'cache-control': 'public, max-age=2592000',
  });
  res.end(bytes);
}
