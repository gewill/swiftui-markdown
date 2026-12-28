import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Resolve from the plugin, even when npm installs its KaTeX in a nested directory.
const fromPlugin = createRequire(import.meta.resolve('rehype-katex'));
export const katexDist = new URL('./', pathToFileURL(fromPlugin.resolve('katex')));

export async function formulaStylesheet() {
  const css = await readFile(new URL('katex.min.css', katexDist), 'utf8');
  // The offline bundle ships WOFF2 only. Skip older fallback formats.
  return css.replace(/,url\(fonts\/[^)]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, '').trimEnd() + '\n';
}
