/**
 * Reads a build from an Upgrades screenshot off the page thread (issue #321).
 * Message in: { id, image, mods, arcanes }. Message out: { id, result } or { id, error }.
 */
import { readBuild } from './build-read.js';
import { glyphModel } from './build-glyphs.js';

let models = null;
async function loadModels() {
  if (!models) {
    const json = await (await fetch(new URL('./build-import/glyphs.json', import.meta.url))).json();
    models = { mods: glyphModel(json.mods), arcanes: glyphModel(json.arcanes) };
  }
  return models;
}

self.addEventListener('message', async ({ data }) => {
  try {
    const result = readBuild(data.image, { mods: data.mods, arcanes: data.arcanes, models: await loadModels() });
    self.postMessage({ id: data.id, result });
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
  }
});
