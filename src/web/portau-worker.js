/**
 * Runs the slow Portau work off the page thread, so neither a search nor a photo read freezes the UI.
 * Message in: { id, job: 'analyse', position, options } or { id, job: 'read', image }.
 * Message out: { id, result } or { id, error }.
 */
import { analyse } from './portau-solver.js';
import { readPhoto } from './portau-vision.js';

const jobs = {
  analyse: (data) => analyse(data.position, data.options),
  read: (data) => readPhoto(data.image),
};

self.addEventListener('message', async ({ data }) => {
  try {
    self.postMessage({ id: data.id, result: await jobs[data.job](data) });
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
  }
});
