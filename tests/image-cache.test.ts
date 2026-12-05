/**
 * The image cache behind /card/ and /img/ (src/image-cache.ts). Upstream is a local HTTP server the
 * test controls, the cache a fresh temporary folder: the files on disk are what is under test.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveImage, type ImageSource } from '../src/image-cache.ts';

/** What serveImage sent back: the status, headers and body it gave the response. */
interface Recorded { status: number; headers: Record<string, string>; body: Buffer | string | undefined }

/** A stand-in for the server's response that keeps what serveImage writes. */
function recordingResponse(): { res: ServerResponse; recorded: Recorded } {
  const recorded: Recorded = { status: 0, headers: {}, body: undefined };
  const res = {
    writeHead(status: number, headers: Record<string, string> = {}) { recorded.status = status; recorded.headers = headers; return res; },
    end(body?: Buffer | string) { recorded.body = body; return res; },
  };
  return { res: res as unknown as ServerResponse, recorded };
}

type Upstream = (req: IncomingMessage, res: ServerResponse) => void;

/** Runs `body` with an upstream that answers every request with `answer` and an empty cache folder. */
async function withUpstream(answer: Upstream, body: (source: ImageSource) => Promise<void>): Promise<void> {
  const upstream = createServer(answer);
  await new Promise<void>((resolve) => { upstream.listen(0, '127.0.0.1', resolve); });
  const { port } = upstream.address() as AddressInfo;
  const root = await mkdtemp(join(tmpdir(), 'wfcalc-image-cache-'));
  try {
    await body({ root, upstream: (file) => `http://127.0.0.1:${String(port)}/${file}`, userAgent: 'test', missing: 'no image' });
  } finally {
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => { upstream.close(() => { resolve(); }); });
    await rm(root, { recursive: true, force: true });
  }
}

/** Eight bytes that start a PNG file. */
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const pngUpstream: Upstream = (_req, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG_BYTES); };
const htmlUpstream: Upstream = (_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>rate limited</html>'); };
const missingUpstream: Upstream = (_req, res) => { res.writeHead(404); res.end(); };
/** Promises 1000 bytes, sends 100, then drops the connection. */
const brokenUpstream: Upstream = (_req, res) => {
  res.writeHead(200, { 'content-type': 'image/png', 'content-length': '1000' });
  res.write(Buffer.alloc(100));
  setImmediate(() => { res.destroy(); });
};

void test('a fetched image is served as an image and kept in the cache', async () => {
  await withUpstream(pngUpstream, async (source) => {
    const { res, recorded } = recordingResponse();
    await serveImage(res, 'Serration.png', source);
    assert.equal(recorded.status, 200);
    assert.equal(recorded.headers['content-type'], 'image/png');
    assert.deepEqual(await readFile(join(source.root, 'Serration.png')), PNG_BYTES);
  });
});

void test('a fetched image leaves no temporary file next to it', async () => {
  await withUpstream(pngUpstream, async (source) => {
    const { res } = recordingResponse();
    await serveImage(res, 'Serration.png', source);
    assert.deepEqual(await readdir(source.root), ['Serration.png']);
  });
});

void test('an image upstream does not have is a 404 and leaves nothing in the cache', async () => {
  await withUpstream(missingUpstream, async (source) => {
    const { res, recorded } = recordingResponse();
    await serveImage(res, 'Serration.png', source);
    assert.equal(recorded.status, 404);
    assert.deepEqual(await readdir(source.root), []);
  });
});

void test('a body that breaks off midway leaves nothing in the cache', async () => {
  await withUpstream(brokenUpstream, async (source) => {
    const { res } = recordingResponse();
    await assert.rejects(serveImage(res, 'Serration.png', source));
    assert.deepEqual(await readdir(source.root), []);
  });
});

// #91: an upstream page that is not an image (an error or rate-limit page sent with 200) must not be
// cached, or it would be served for 30 days as image/png.
void test('an upstream answer that is not an image is not cached', async () => {
  await withUpstream(htmlUpstream, async (source) => {
    const { res } = recordingResponse();
    await serveImage(res, 'Serration.png', source);
    assert.deepEqual(await readdir(source.root), []);
  });
});

void test('an upstream answer that is not an image is not served as one', async () => {
  await withUpstream(htmlUpstream, async (source) => {
    const { res, recorded } = recordingResponse();
    await serveImage(res, 'Serration.png', source);
    assert.notEqual(recorded.status, 200);
  });
});
