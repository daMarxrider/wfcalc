/**
 * The API in a Web Worker, for the GitHub Pages build: src/pages/pages.js posts each of the UI's
 * /api/ requests here and gets back what the Node server would have sent.
 */
import { handleApi } from '../api.ts';
import { setLiveWorldState } from '../drops/api.ts';
import { readWarframestat } from '../drops/worldstate.ts';

// DE's world state sends no CORS header; WFCD's API does (the privacy note in index.html names it).
setLiveWorldState(readWarframestat);

// The worker scope, typed by hand: tsconfig has no DOM or WebWorker lib.
const scope = globalThis as unknown as { onmessage: (event: { data: WorkerMessage }) => void; postMessage: (message: object) => void };

/** From pages.js: a request, or the stop for one still running. */
type WorkerMessage = { id: number; abort: true } | { id: number; abort?: undefined; method: string; url: string; body: string };
const running = new Map<number, AbortController>();

async function answer(data: WorkerMessage): Promise<void> {
  if (data.abort) { running.get(data.id)?.abort(new Error('stopped by the client')); return; }
  const { id, method, url, body } = data;
  const post = (message: object): void => { scope.postMessage({ id, ...message }); };
  let parsed: unknown = {};
  try {
    if (body) parsed = JSON.parse(body);
  } catch {
    post({ reply: { status: 400, body: { error: 'request body is not valid JSON', code: 'invalid_json' } } }); return;
  }
  const stopped = new AbortController();
  running.set(id, stopped);
  try {
    const reply = await handleApi(method, new URL(url), parsed, { signal: stopped.signal, progress: (line) => { post({ line }); } });
    post({ reply: reply ?? { status: 404, body: { error: 'not found' } } });
  } catch (error) {
    console.error(error);
    post({ reply: { status: 500, body: { error: String(error) } } });
  } finally {
    running.delete(id);
  }
}

scope.onmessage = ({ data }) => { void answer(data); };
