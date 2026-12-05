#!/usr/bin/env node
/**
 * Local web UI + JSON API.
 *
 *   node src/server.ts [--port 7777] [--host 127.0.0.1]
 *
 * No dependencies: a small http server that serves src/web/ and a handful of
 * JSON endpoints. The API is deliberately plain so that scripts and AI agents can
 * drive it the same way the browser does (see docs/api.md).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { art, handleApi, snapshot } from './api.ts';
import { InputError } from './errors.ts';

const WEB_ROOT = new URL('./web/', import.meta.url).pathname;
/** Mod artwork cache: fetched once from the WFCD export repo, then served locally. */
const IMG_ROOT = new URL('../data/img/', import.meta.url).pathname;
/** Full in-game card art served by the wiki (frame included), cached the same way. */
const CARD_ROOT = new URL('../data/cards/', import.meta.url).pathname;
const CARD_UPSTREAM = 'https://wiki.warframe.com/w/Special:FilePath';
const IMG_UPSTREAM = 'https://raw.githubusercontent.com/WFCD/warframe-items/master/data/img';
const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const hostArg = args.indexOf('--host');
const PORT = portArg >= 0 ? Number(args[portArg + 1]) : 7777;
const HOST = hostArg >= 0 ? args[hostArg + 1] : '127.0.0.1';

/** The entries of a WFCD export file as plain objects; none when the file is absent (data/raw is not in git). */
function exportEntries(file: string): Record<string, unknown>[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(new URL(`../data/raw/wfcd-${file}.json`, import.meta.url).pathname, 'utf8'));
  } catch {
    /* the export may be absent; the UI just shows no art */
    return [];
  }
  return Array.isArray(raw) ? raw.filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object') : [];
}

const text = (entry: Record<string, unknown>, key: string): string | undefined => (typeof entry[key] === 'string' ? entry[key] : undefined);

/** Mod artwork the snapshot lacks, from WFCD's export when we have it. */
for (const mod of exportEntries('Mods')) {
  const name = text(mod, 'name');
  const imageName = text(mod, 'imageName');
  if (name !== undefined && imageName !== undefined && !art.mod.has(name)) art.mod.set(name, imageName);
}

/** Weapon artwork and melee stance polarity, from the same export. */
for (const file of ['Primary', 'Secondary', 'Melee', 'Arch-Gun', 'Arch-Melee', 'SentinelWeapons']) {
  for (const weapon of exportEntries(file)) addWeaponArt(weapon);
}

function addWeaponArt(weapon: Record<string, unknown>): void {
  const name = text(weapon, 'name');
  if (name === undefined) return;
  const imageName = text(weapon, 'imageName');
  const stancePolarity = text(weapon, 'stancePolarity');
  if (imageName !== undefined) art.weapon.set(name, imageName);
  if (stancePolarity !== undefined) art.stance.set(name, stancePolarity);
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(payload);
}

const MAX_BODY = 1_000_000;
/**
 * The GPU brute force's exact pass gets the GPU's shortlist as mod names: 20,000 combinations
 * by default, up to 100,000 (api.ts isCombinationList), about 200 bytes each.
 */
const MAX_SHORTLIST_BODY = 24_000_000;
const SHORTLIST_ROUTES = new Set(['/api/bruteforce/gpu-finish']);

async function readBody(req: IncomingMessage, limit: number): Promise<object> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new InputError(`request body is too large (${String(limit / 1_000_000)} MB limit)`, 'body_too_large');
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new InputError('request body is not valid JSON', 'invalid_json');
  }
  // `null`, numbers and arrays carry no fields; handlers read body.weapon and friends.
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {};
}

/** A page on another site can POST to localhost: only accept requests that come from this server's own pages. */
function foreignOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    return true;
  }
}

/** An /api/ request: answered as JSON, or streamed as NDJSON lines. False when no route takes it. */
async function serveApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (foreignOrigin(req)) { json(res, 403, { error: 'cross-origin request refused', code: 'bad_origin' }); return true; }
  // A dropped connection (the Find tab's stop button) stops the search behind it.
  const stopped = new AbortController();
  res.on('close', () => { if (!res.writableFinished) stopped.abort(new Error('stopped by the client')); });
  const ndjson = (): void => { if (!res.headersSent) res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' }); };
  const answer = await handleApi(req.method ?? 'GET', url, await readBody(req, SHORTLIST_ROUTES.has(url.pathname) ? MAX_SHORTLIST_BODY : MAX_BODY), {
    signal: stopped.signal,
    progress: (line) => { ndjson(); res.write(`${JSON.stringify(line)}\n`); },
  });
  if (!answer) return false;
  if (!answer.status) return true;
  if (!answer.stream) { json(res, answer.status, answer.body); return true; }
  ndjson();
  res.write(`${JSON.stringify(answer.body)}\n`);
  res.end();
  return true;
}

/** Where an image is cached and fetched from on first use. */
interface ImageSource { root: string; upstream: (file: string) => string; userAgent: string; missing: string }

/** Wiki card art: the full in-game card (frame, name and stat baked in). */
const CARD_SOURCE: ImageSource = {
  root: CARD_ROOT,
  upstream: (file) => `${CARD_UPSTREAM}/${encodeURIComponent(file)}?width=220`,
  userAgent: 'wfcalc/0.1 (personal damage calculator)',
  missing: 'no card',
};
const IMG_SOURCE: ImageSource = { root: IMG_ROOT, upstream: (file) => `${IMG_UPSTREAM}/${file}`, userAgent: 'wfcalc/0.1', missing: 'no image' };

/** An image from the cache, fetched and cached on first request (which keeps the tool offline afterwards). */
async function serveImage(res: ServerResponse, file: string, source: ImageSource): Promise<void> {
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

/**
 * Wiki file names can hold parentheses and apostrophes ("IncarnonReloadSpeed(xWhite).png");
 * still no slashes, so the name cannot leave the cache folder.
 */
function cardName(pathname: string): string | null {
  let file = '';
  try { file = decodeURIComponent(pathname.slice(6)); } catch { /* malformed escape: rejected below */ }
  return /^[\w.'()-]+\.(png|jpe?g|webp)$/i.test(file) && !file.startsWith('.') ? file : null;
}

async function serveStatic(res: ServerResponse, url: URL): Promise<void> {
  const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const path = join(WEB_ROOT, normalize(relative).replace(/^(\.\.[/\\])+/, ''));
  const file = await readFile(path);
  res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'application/octet-stream' });
  res.end(file);
}

async function route(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (url.pathname.startsWith('/api/') && await serveApi(req, res, url)) return;
  // Full mod cards from the wiki, cached on first use.
  if (url.pathname.startsWith('/card/')) {
    const file = cardName(url.pathname);
    if (file === null) json(res, 400, { error: 'bad card name' });
    else await serveImage(res, file, CARD_SOURCE);
    return;
  }
  // Mod artwork: cached on first request, then served from disk.
  if (url.pathname.startsWith('/img/')) {
    const file = url.pathname.slice(5);
    if (!/^[\w.-]+\.(png|jpe?g|webp)$/i.test(file)) json(res, 400, { error: 'bad image name' });
    else await serveImage(res, file, IMG_SOURCE);
    return;
  }
  await serveStatic(res, url);
}

function serveError(res: ServerResponse, error: unknown): void {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT' || code === 'EISDIR') {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
    return;
  }
  // Bad input from any route (a level of "abc") is the caller's mistake, not a server fault.
  if (error instanceof InputError) { json(res, 400, { error: error.message, code: error.code }); return; }
  console.error(error);
  json(res, 500, { error: 'internal error' });
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  route(req, res, url).catch((error: unknown) => { serveError(res, error); });
});

/** Every reachable address, so opening the UI from the phone is copy-paste. */
function printAddresses(): void {
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    for (const address of addrs ?? []) {
      if (address.family === 'IPv4' && !address.internal) console.log(`  also on http://${address.address}:${String(PORT)}  (${name})`);
    }
  }
}

server.listen(PORT, HOST, () => {
  console.log(`wfcalc web UI: http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${String(PORT)}`);
  if (HOST === '0.0.0.0') printAddresses();
  console.log(`data: ${String(Object.keys(snapshot.weapons).length)} weapons, ${String(Object.keys(snapshot.mods).length)} mods, ${String(Object.keys(snapshot.enemies).length)} enemies`);
});
