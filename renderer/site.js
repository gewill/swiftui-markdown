// GitHub renders Mermaid and resolves links against the source tree. Pages
// serves only the generated website, so give it a static diagram and permalinks.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { renderMermaidSVG } from 'beautiful-mermaid';

const markdown = await readFile(new URL('../README.md', import.meta.url), 'utf8');
const diagram = markdown.match(/^```mermaid\n([\s\S]*?)\n```$/m);
if (!diagram) throw new Error('Missing renderer diagram in README.md');
const svg = renderMermaidSVG(diagram[1], {
  bg: '#f6f8fc', fg: '#153454', accent: '#057a6b', font: 'Arial',
  padding: 20, layerSpacing: 35, line: '#386689', border: '#8caec6', surface: '#ffffff'
}).replace(/^[ \t]*@import .*$/gm, '');

const { GITHUB_REPOSITORY = 'gewill/swiftui-markdown', GITHUB_SHA = 'main' } = process.env;
const source = `https://github.com/${GITHUB_REPOSITORY}/blob/${GITHUB_SHA}/`;
const page = markdown
  .replace(/\]\((?!https?:|#)([^)\s]+)\)/g, `](${source}$1)`)
  .replace(diagram[0], '![From the SwiftUI web view through unified to sanitized HTML](renderer.svg)');

await mkdir('website', { recursive: true });
await writeFile('website/renderer.svg', svg);
await writeFile('site-readme.md', page);
