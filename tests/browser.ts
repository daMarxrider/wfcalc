/**
 * A headless Chromium-family browser for the end-to-end tests (gpu-browser, pages-browser), driven
 * over the DevTools protocol. One copy of the startup, so both tests fail the same readable way:
 * a browser that dies or never lists a page says why, with its exit code and its own output (#150).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Brave, Chrome or Chromium, whichever is installed first; WFCALC_BROWSER picks one. */
// Chrome before Chromium: on GitHub's Ubuntu runners `chromium` never opened its debug port (likely the snap).
export const browserName = [process.env.WFCALC_BROWSER, 'brave', 'google-chrome-stable', 'google-chrome', 'chromium']
  .filter((name): name is string => Boolean(name))
  .find((name) => spawnSync('/usr/bin/which', [name]).status === 0);

/** A running browser: run an expression in a page, then close it. */
export interface Browser {
  /** The DevTools port, for a test that drives a page itself (device emulation, several steps). */
  port: number;
  /** Evaluates an async expression in the page at `url` and returns its value. */
  evaluate: (url: string, expression: string) => Promise<unknown>;
  /** Stops the browser and removes its profile. */
  close: () => Promise<void>;
}

/** How long a browser gets to open its debug port and list a page. */
const START_BUDGET_MS = 15_000;
/** After this long with no page listed, the test opens one itself. */
const OPEN_PAGE_AFTER_MS = 5000;
/** How much of the browser's stderr goes into an error message. */
const OUTPUT_KEPT = 4000;

/** The browser process and what it said, for the error message when it fails. */
interface Running { child: ChildProcess; profile: string; output: string; exit: string | null }

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Starts the browser and waits until it lists a page. A start that fails gets one more try, since
 * the cause can lie outside the test (a runner that is short of memory); the first failure is logged
 * so CI shows it.
 */
export async function launchBrowser(): Promise<Browser> {
  try {
    return await launchOnce();
  } catch (first) {
    console.warn(`browser start failed, trying once more:\n${messageOf(first)}`);
    try {
      return await launchOnce();
    } catch (second) {
      throw new Error(`${messageOf(second)}\n(the first start failed too: ${messageOf(first)})`, { cause: second });
    }
  }
}

async function launchOnce(): Promise<Browser> {
  if (!browserName) throw new Error('no Chromium-family browser installed');
  const profile = mkdtempSync(join(tmpdir(), 'wfcalc-browser-'));
  // Port 0: the browser takes a free port and names it on stderr, so it cannot clash with another process.
  // --enable-unsafe-swiftshader: from Chrome 159 a headless browser without a GPU (CI) offers its software
  // WebGPU adapter only with it (#353); a real GPU is still used where there is one.
  const child = spawn(browserName, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const running: Running = { child, profile, output: '', exit: null };
  child.stderr.on('data', (chunk) => { running.output = (running.output + String(chunk)).slice(-OUTPUT_KEPT); });
  child.on('exit', (code, signal) => { running.exit = code === null ? `signal ${String(signal)}` : `code ${String(code)}`; });
  child.on('error', (error) => { running.exit = `spawn error: ${error.message}`; });
  try {
    const port = await debugPort(running);
    await waitForPage(running, port);
    return { port, evaluate: (url, expression) => evaluate(port, url, expression), close: () => close(running) };
  } catch (error) {
    await close(running);
    const exit = running.exit ? `, exited with ${running.exit}` : '';
    throw new Error(`${browserName}: ${messageOf(error)}${exit}\n--- browser stderr ---\n${running.output.trim() || '(nothing)'}`, { cause: error });
  }
}

/** The debug port from the browser's "DevTools listening on ws://127.0.0.1:<port>/..." line. */
async function debugPort(running: Running): Promise<number> {
  const until = Date.now() + START_BUDGET_MS;
  while (Date.now() < until) {
    const port = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(running.output)?.[1];
    if (port) return Number(port);
    if (running.exit) throw new Error('exited before it opened its debug port');
    await pause(100);
  }
  throw new Error(`opened no debug port in ${String(START_BUDGET_MS / 1000)} s`);
}

interface Target { type: string; webSocketDebuggerUrl: string }

async function pages(port: number): Promise<Target[]> {
  const listed = await (await fetch(`http://127.0.0.1:${String(port)}/json/list`)).json() as Target[];
  return listed.filter((target) => target.type === 'page');
}

/** Waits until the browser lists a page, and opens one itself when none shows up in time. */
async function waitForPage(running: Running, port: number): Promise<void> {
  let opened = false;
  const start = Date.now();
  while (Date.now() < start + START_BUDGET_MS) {
    if (running.exit) throw new Error('exited before it listed a page');
    try {
      if ((await pages(port)).length) return;
      if (!opened && Date.now() > start + OPEN_PAGE_AFTER_MS) {
        opened = true;
        console.warn('the browser listed no page, opening one');
        await fetch(`http://127.0.0.1:${String(port)}/json/new?about:blank`, { method: 'PUT' });
      }
    } catch {
      // The port answers a moment after the browser names it.
    }
    await pause(100);
  }
  throw new Error(`listed no page in ${String(START_BUDGET_MS / 1000)} s`);
}

/** Evaluates an async expression in the page at `url` over the DevTools protocol. */
async function evaluate(port: number, url: string, expression: string): Promise<unknown> {
  const page = (await pages(port)).at(0);
  if (!page) throw new Error('the browser has no page left');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', () => { reject(new Error(`no DevTools connection to ${page.webSocketDebuggerUrl}`)); });
  });
  let id = 0;
  const pending = new Map<number, (message: DevToolsReply) => void>();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as DevToolsReply;
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  const send = (method: string, params = {}): Promise<DevToolsReply> => new Promise((resolve) => {
    pending.set(++id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
  try {
    await send('Page.enable');
    await send('Page.navigate', { url });
    await pause(1500);
    const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (reply.result?.exceptionDetails) throw new Error(JSON.stringify(reply.result.exceptionDetails));
    return reply.result?.result?.value;
  } finally {
    socket.close();
  }
}

interface DevToolsReply { id: number; result?: { exceptionDetails?: unknown; result?: { value?: unknown } } }

/** Stops the browser, waits for it to exit (it writes to its profile until then) and removes the profile. */
async function close(running: Running): Promise<void> {
  const { child } = running;
  // A browser that already died never sends 'exit' again: waiting for it hung CI for 300 s.
  const closed = child.exitCode === null && child.signalCode === null ? new Promise((resolve) => child.once('exit', resolve)) : null;
  child.kill();
  await closed;
  rmSync(running.profile, { recursive: true, force: true, maxRetries: 5 });
}
