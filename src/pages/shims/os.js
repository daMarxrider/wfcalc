// node:os for the GitHub Pages build (tools/build-pages.ts points the import here).
// A warm pool thread costs ~80 MB, so a many-core browser does not get more than 8 of them.
export const availableParallelism = () => Math.min(navigator.hardwareConcurrency || 4, 8);
