#!/usr/bin/env node
/**
 * Builds src/web/portau/templates.json: the corner-index patches (portau-glyphs.js) of the 56 official
 * Portau cards, which photo reading matches against. The card images come from the warframe.com
 * Portau minigame (the same art as in game), cached in data/raw/portau/.
 *
 *   node tools/portau-templates.ts
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOKER, SLOTS, SUITS } from '../src/web/portau-game.js';
import { patchFrom, windowInk } from '../src/web/portau-glyphs.js';
import type { Point } from '../src/web/portau-vision.js';
import { decodePng } from './png.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const CACHE = join(ROOT, 'data/raw/portau');
const UPSTREAM = 'https://www-static.warframe.com/images/promo/portau';
const BORDER = 0.022;
const ASPECT = 409 / 573;
const RANK_FILE: Record<number, string> = { 0: 'a', 10: 'jack', 11: 'queen', 12: 'king', [JOKER]: 'joker' };

async function cardPng(name: string): Promise<Buffer> {
  const file = join(CACHE, name);
  if (!existsSync(file)) {
    const response = await fetch(`${UPSTREAM}/${name}`);
    if (!response.ok) throw new Error(`${name}: HTTP ${String(response.status)}`);
    mkdirSync(CACHE, { recursive: true });
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  }
  return readFileSync(file);
}

const templates = [];
for (const suit of SUITS) {
  for (let kind = 0; kind <= JOKER; kind++) {
    const img = decodePng(await cardPng(`${suit}-${RANK_FILE[kind] ?? String(kind + 1)}.png`));
    // Inside the thin gold border the PNGs have and the in-game cards do not.
    const [bx, by] = [img.width * BORDER, img.height * BORDER * ASPECT];
    const quad: Point[] = [[bx, by], [img.width - bx, by], [img.width - bx, img.height - by], [bx, img.height - by]];
    const patch = patchFrom(windowInk(img, quad));
    templates.push({ kind, suit, patch });
  }
}
writeFileSync(join(ROOT, 'src/web/portau/templates.json'), `${JSON.stringify(templates)}\n`);
console.log(`templates.json: ${String(templates.length)} cards (${String(SLOTS)} ranks and the Joker, ${String(SUITS.length)} suits)`);
