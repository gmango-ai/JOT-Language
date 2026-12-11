// Bundles the language server and its tests with esbuild.
//
// The server is CommonJS (vscode-languageserver), while the v0.5 compiler it
// uses (`jotlang/v05`) is an ES module. Bundling inlines the compiler from its
// source, so `dist/server.js` is one self-contained file that any editor can
// run with `node dist/server.js --stdio`.

import { build, context } from 'esbuild';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const tests = readdirSync(join(root, 'src/test')).filter((f) => f.endsWith('.test.ts')).map((f) => join(root, 'src/test', f));

const common = {
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  sourcemap: true,
  alias: { 'jotlang/v05': join(root, '../compiler/src/v05/index.ts') },
  logLevel: 'warning',
};

const targets = [
  { ...common, entryPoints: [join(root, 'src/server.ts')], outfile: join(root, 'dist/server.js') },
  { ...common, entryPoints: tests, outdir: join(root, 'dist/test') },
];

if (process.argv.includes('--watch')) {
  for (const options of targets) await (await context(options)).watch();
  console.log('Watching src/ …');
} else {
  await Promise.all(targets.map((options) => build(options)));
}
