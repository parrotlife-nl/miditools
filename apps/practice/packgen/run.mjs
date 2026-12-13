// Writes the built-in packs to apps/practice/packs/: node apps/practice/packgen/run.mjs
// Each generated pack folder is emptied first, so an exercise taken out of the generator leaves no file behind.
// Other folders in packs/ (packs dropped in by hand) are left alone.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const alias = (name) => ({ find: new RegExp(`^@miditools/${name}$`), replacement: here(`../../../packages/${name}/src/index.ts`) });

const { renderPacks, PACKS } = (await runnerImport(here('./render.ts'), { configFile: false, resolve: { alias: [alias('core')] } })).module;
const root = here('../packs');
for (const p of PACKS) rmSync(join(root, p.id), { recursive: true, force: true });
let files = 0;
let bytes = 0;
for (const [path, data] of renderPacks()) {
  const to = join(root, path);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, data);
  files++;
  bytes += typeof data === 'string' ? Buffer.byteLength(data) : data.length;
}
console.log(`packs written: ${files} files, ${(bytes / 1024).toFixed(1)} KiB in ${root}`);
