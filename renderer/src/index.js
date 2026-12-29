// Adapted from @wcj/markdown-to-html 3.0.6. See LICENSE for attribution.
import './compat.js';
import { unified } from 'unified';
import { VFile } from 'vfile';
import parse from 'remark-parse';
import { dollarMath, keepLiteralCode } from '../dollar-math.js';
import gfm from 'remark-gfm';
import toHast from 'remark-rehype';
import highlight from 'rehype-prism-plus';
import raw from 'rehype-raw';
import video from 'rehype-video';
import attributes from 'rehype-attr';
import ignore from 'rehype-ignore';
import rewriteTree, { getCodeString } from 'rehype-rewrite';
import katex from 'rehype-katex';
import stringify from 'rehype-stringify';

export { getCodeString };

// rehype-video 2.3.3 uses class arrays. Keep its generated HAST compatible
// with the previous renderer, including what custom rehype plugins receive.
function compatibleVideo(options) {
  const transform = video.call(this, options);
  return tree => {
    const paragraphs = [];
    function collect(node) {
      if (node.type === 'element' && node.tagName === 'p') paragraphs.push(node);
      for (const child of node.children || []) collect(child);
    }
    function restoreClasses(node) {
      if (Array.isArray(node.properties?.className)) {
        node.properties.className = node.properties.className.join(' ');
      }
      for (const child of node.children || []) restoreClasses(child);
    }
    collect(tree);
    transform(tree);
    // Only a paragraph converted by the plugin can become a details node.
    for (const node of paragraphs) {
      if (node.tagName === 'details') restoreClasses(node);
    }
  };
}

// main.js protects ordinary code and oversized formulas before this pass.
// Keep the code node's source position for the scroll-sync annotation.
function markFormula(node, parent) {
  const classes = node.properties.className;
  const code = getCodeString(node.children);
  if (Array.isArray(classes) && classes.some(name => /language-katex/i.test(name))) {
    if (parent?.type === 'element') parent.properties.className = ['language-katex'];
    classes.push('math', 'math-display');
    node.children = [{ type: 'text', value: code }];
  }
  if (/^katex/i.test(code)) {
    node.properties.className = ['math', 'math-inline'];
    node.children = [{ type: 'text', value: code.replace(/^KaTeX:(\s.)?/i, '') }];
  }
}

// This synchronous browser entry point is called once per changed document
// fragment. A fresh processor keeps plugin state local to that fragment.
export default function render(source = '', options = {}) {
  const {
    remarkPlugins = [], rehypePlugins = [], filterPlugins, rewrite,
    remarkRehypeOptions, showLineNumbers = true, katexOptions = {}, hastNode, dollarFormulas = false
  } = options;

  function plugins(stage, list) {
    return typeof filterPlugins === 'function' ? filterPlugins(stage, list) : list;
  }

  function visit(node, index, parent) {
    if (node.type === 'element' && node.tagName === 'code') markFormula(node, parent);
    if (typeof rewrite === 'function') rewrite(node, index, parent);
  }

  // The preview filters the video plugin and wraps the first plugin to skip
  // highlighting very long code blocks. Run rewrite before KaTeX creates DOM.
  const processor = unified()
    .use(parse)
    .use(plugins('remark', [gfm, ...(dollarFormulas ? [dollarMath] : []), ...remarkPlugins]))
    // Raw HTML stays in the tree until main.js sanitizes the resulting HTML
    // in an inert template. Never insert the return value directly into a page.
    .use(toHast, { ...remarkRehypeOptions, allowDangerousHtml: true })
    .use(plugins('rehype', [
      [highlight, { ignoreMissing: true, showLineNumbers }],
      raw,
      ...(dollarFormulas && /<(?:code|pre)\b/i.test(source) ? [keepLiteralCode] : []),
      [compatibleVideo, { test: url => /\.(mp4|mov)|[?&]rehype=video/i.test(url) }],
      [attributes, { properties: 'attr', codeBlockParames: false }],
      ignore,
      ...rehypePlugins,
      [rewriteTree, { rewrite: visit }],
      [katex, katexOptions],
      stringify
    ]));

  const file = new VFile({ value: source });
  const tree = processor.runSync(processor.parse(file), file);
  return hastNode ? tree : processor.stringify(tree, file);
}
