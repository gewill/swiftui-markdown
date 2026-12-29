import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { preserveTextTokens } from './text-compat.js';
import { supportOldWebKit } from './old-webkit.js';
import { formulaStylesheet } from './katex-assets.js';
import { notices } from './notices.js';
import { rollup } from 'rollup';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import json from '@rollup/plugin-json';
import terser from '@rollup/plugin-terser';

const resources = new URL('../Sources/Markdown/Resources/web.bundle/', import.meta.url);
const bundle = await rollup({
  input: fileURLToPath(new URL('./src/index.js', import.meta.url)),
  plugins: [preserveTextTokens(), supportOldWebKit(), json(), nodeResolve({ browser: true }), commonjs({ transformMixedEsModules: true })],
  onwarn(warning, warn) {
    if (warning.code === 'UNRESOLVED_IMPORT') throw new Error(warning.message);
    // Known transpiler helpers and internal traversal cycle in the selector engine.
    if (warning.code === 'THIS_IS_UNDEFINED' && warning.id?.includes('/css-selector-parser/dist/mjs/')) return;
    if (warning.code === 'CIRCULAR_DEPENDENCY' && warning.ids.every(id => id.includes('/hast-util-select/lib/'))) return;
    warn(warning);
  }
});

try {
  const { output } = await bundle.generate({
    format: 'umd',
    name: 'markdown',
    exports: 'named',
    banner: '/*! SwiftUI Markdown | Based on @wcj/markdown-to-html 3.0.6, MIT © 2026 kenny wang | See markdown.NOTICES.txt */',
    plugins: [terser({ maxWorkers: 1 })]
  });
  if (output.length !== 1 || output[0].imports.length || output[0].dynamicImports.length) {
    throw new Error('The offline preview requires one self-contained script.');
  }
  const files = {
    'markdown.min.js': output[0].code,
    'markdown.NOTICES.txt': await notices(output[0].modules),
    'katex.css': await formulaStylesheet()
  };
  for (const [name, content] of Object.entries(files)) {
    const target = new URL(name, resources);
    if (!process.argv.includes('--check')) {
      await writeFile(target, content);
    } else if (await readFile(target, 'utf8') !== content) {
      throw new Error(`Stale ${name}. Run npm --prefix renderer run build.`);
    }
  }
} finally {
  await bundle.close();
}
