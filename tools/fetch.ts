/**
 * Downloads every upstream source into data/raw/.
 *
 * Two kinds of sources:
 *  - WFCD/warframe-items JSON (game export data: weapons, mods, enemies, arcanes)
 *  - WARFRAME Wiki raw wikitext/Lua modules (mechanics, modifier axes, damage matrix)
 *
 * Run: node tools/fetch.ts [--force | --export]
 * Existing files are skipped unless --force, so a partial download can be resumed. DE's Public
 * Export is the exception: its index is checked every run and a new version is downloaded.
 * --export does only that step. The list of
 * sources is in tools/sources.ts, which tools/sync.ts watches.
 */
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { WFCD_ITEMS, WIKI_PAGE_SOURCES, WIKI_CATEGORY_SOURCES } from './sources.ts';
import { PUBLIC_EXPORT_FILES, PUBLIC_EXPORT_INDEX, downloadExport, exportIndex, indexEntry } from './lib/public-export.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const RAW = join(ROOT, 'data/raw');

const WFCD = 'https://raw.githubusercontent.com/WFCD/warframe-items/master/data/json';
const WIKI = 'https://wiki.warframe.com/w';
// The MediaWiki API lives at the site root, not under /w like the raw wikitext.
const WIKI_API = 'https://wiki.warframe.com/api.php';

const force = process.argv.includes('--force');
const exportOnly = process.argv.includes('--export');

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).size > 0;
  } catch {
    return false;
  }
}

async function fetchTo(url: string, out: string, validate?: (text: string) => void): Promise<void> {
  if (!force && (await exists(out))) {
    console.log(`skip   ${out.slice(ROOT.length)}`);
    return;
  }
  const res = await fetch(url, {
    headers: { 'user-agent': 'wfcalc/0.1 (personal offline damage calculator)' },
    // A stalled upstream must fail and be retryable, not hang the whole update forever.
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`${String(res.status)} ${res.statusText} for ${url}`);
  const text = await res.text();
  if (text.length < 200) throw new Error(`suspiciously small response (${String(text.length)} bytes) for ${url}`);
  validate?.(text);
  await writeFile(out, text);
  console.log(`ok     ${out.slice(ROOT.length)}  ${(text.length / 1024).toFixed(0)}KB`);
}

/**
 * Category members through the MediaWiki API, following the continuation token until the wiki
 * stops handing out batches. Written as a JSON array of page titles.
 */
async function fetchCategory(category: string, out: string): Promise<void> {
  if (!force && (await exists(out))) {
    console.log(`skip   ${out.slice(ROOT.length)}`);
    return;
  }
  const titles: string[] = [];
  let cont: string | undefined;
  do {
    const page = await categoryPage(category, cont);
    titles.push(...page.titles);
    cont = page.cont;
  } while (cont);
  if (titles.length < 10) throw new Error(`category ${category} returned only ${String(titles.length)} members`);
  const text = `${JSON.stringify([...new Set(titles)].sort((a, b) => (a < b ? -1 : Number(a > b))), null, 0)}\n`;
  await writeFile(out, text);
  console.log(`ok     ${out.slice(ROOT.length)}  ${String(titles.length)} members`);
}

/** One page of a wiki category's members, and the token for the next page when there is one. */
async function categoryPage(category: string, cont: string | undefined): Promise<{ titles: string[]; cont?: string }> {
  const url = new URL(WIKI_API);
  url.searchParams.set('action', 'query');
  url.searchParams.set('list', 'categorymembers');
  url.searchParams.set('cmtitle', `Category:${category}`);
  url.searchParams.set('cmlimit', '500');
  url.searchParams.set('format', 'json');
  if (cont) url.searchParams.set('cmcontinue', cont);
  const res = await fetch(url, {
    headers: { 'user-agent': 'wfcalc/0.1 (personal offline damage calculator)' },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`${String(res.status)} ${res.statusText} for ${String(url)}`);
  const body = (await res.json()) as { query?: { categorymembers?: { title: string }[] }; continue?: { cmcontinue?: string } };
  return { titles: (body.query?.categorymembers ?? []).map((member) => member.title), cont: body.continue?.cmcontinue };
}

/**
 * DE's Public Export files the rebuild reads: build-data (mods and arcanes newer than WFCD, riven
 * values) and public-export.ts (weapon stats, stack caps). The index is small and names each
 * file's version, so it is checked on every run: the files are downloaded again, all of them
 * together with the index, as soon as one version changed or a copy is missing.
 */
async function fetchPublicExport(): Promise<Promise<void>[]> {
  const paths = [...PUBLIC_EXPORT_FILES.map((name) => `${name}_en.json`), PUBLIC_EXPORT_INDEX].map((file) => join(RAW, file));
  let index: string;
  try {
    index = await exportIndex();
  } catch (error) {
    return [Promise.reject(error instanceof Error ? error : new Error(String(error)))];
  }
  const saved = (await exists(paths.at(-1) ?? '')) ? await readFile(join(RAW, PUBLIC_EXPORT_INDEX), 'utf8') : '';
  const current = PUBLIC_EXPORT_FILES.every((name) => indexEntry(index, name) === indexEntry(saved, name));
  if (!force && current && (await Promise.all(paths.map(exists))).every(Boolean)) {
    for (const path of paths) console.log(`same   ${path.slice(ROOT.length)}`);
    return [];
  }
  await writeFile(join(RAW, PUBLIC_EXPORT_INDEX), index);
  return PUBLIC_EXPORT_FILES.map(async (name) => {
    const out = join(RAW, `${name}_en.json`);
    const { text } = await downloadExport(index, name);
    await writeFile(out, text);
    console.log(`ok     ${out.slice(ROOT.length)}  ${(text.length / 1024).toFixed(0)}KB`);
  });
}

async function main(): Promise<void> {
  await mkdir(RAW, { recursive: true });

  const jobs: Promise<void>[] = [];
  if (exportOnly) {
    jobs.push(...(await fetchPublicExport()));
    await report(jobs);
    return;
  }
  for (const item of WFCD_ITEMS) {
    jobs.push(
      fetchTo(`${WFCD}/${item}.json`, join(RAW, `wfcd-${item}.json`), (text) => {
        const parsed: unknown = JSON.parse(text);
        if (!Array.isArray(parsed) || parsed.length === 0) throw new Error(`${item}.json is not a non-empty array`);
      }),
    );
  }
  for (const [page, file] of WIKI_PAGE_SOURCES) {
    jobs.push(
      fetchTo(`${WIKI}/${encodeURIComponent(page).replace(/%2F/g, '/')}?action=raw`, join(RAW, file), (text) => {
        // Missing pages come back as an HTML error page with status 200.
        if (/<!DOCTYPE html>/i.test(text)) throw new Error(`${page} is missing on the wiki (HTML error page)`);
      }),
    );
  }

  for (const [category, file] of WIKI_CATEGORY_SOURCES) {
    jobs.push(fetchCategory(category, join(RAW, file)));
  }
  jobs.push(...(await fetchPublicExport()));
  await report(jobs);
}

async function report(jobs: Promise<void>[]): Promise<void> {
  const results = await Promise.allSettled(jobs);
  const failed = results.filter((r) => r.status === 'rejected');
  for (const f of failed) console.error(`FAIL   ${(f.reason as Error).message}`);
  if (failed.length) {
    console.error(`\n${String(failed.length)} source(s) failed. Re-run 'node tools/fetch.ts' to retry missing files.`);
    process.exitCode = 1;
  } else {
    console.log(`\nall ${String(jobs.length)} sources present in data/raw/`);
  }
}

await main();
