// node:os for the GitHub Pages build (tools/build-pages.ts points the import here).
/**
 * Most search threads of a tab. All its workers share one 4 GB heap address space, however much memory the device has,
 * and a search thread took up to 140 MB: 28 of them peaked at 3.9 GB (#438). navigator.deviceMemory says nothing about that limit.
 */
const MAX_THREADS = 16;
export const availableParallelism = () => Math.min(navigator.hardwareConcurrency || 4, MAX_THREADS);
