import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { parse } from 'acorn';
import test from 'node:test';
import { katexDist } from '../katex-assets.js';
import { JSDOM, VirtualConsole } from 'jsdom';

// Run the same browser bundle that ships in the Swift package. Supplying the
// previous bundle is optional, so ordinary tests never fetch an old renderer.
function argument(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  assert.ok(process.argv[index + 1], `${name} needs a path`);
  return resolve(process.argv[index + 1]);
}

const resources = new URL('../../Sources/Markdown/Resources/web.bundle/', import.meta.url);
const candidatePath = argument('--candidate') || process.env.RENDERER_CANDIDATE ||
  fileURLToPath(new URL('markdown.min.js', resources));
const baselinePath = argument('--baseline') || process.env.RENDERER_BASELINE;

function loadRenderer(path, prepare = '') {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    runScripts: 'outside-only',
    url: 'https://preview.invalid/',
    virtualConsole: new VirtualConsole(),
  });
  new Script(prepare).runInContext(dom.getInternalVMContext());
  new Script(readFileSync(path, 'utf8'), { filename: path })
    .runInContext(dom.getInternalVMContext(), { timeout: 10_000 });
  assert.equal(typeof dom.window.markdown?.default, 'function');
  return { api: dom.window.markdown, dom };
}

const candidate = loadRenderer(candidatePath);
const baseline = baselinePath ? loadRenderer(baselinePath) : undefined;
test.after(() => {
  candidate.dom.window.close();
  baseline?.dom.window.close();
});

function json(value) {
  return JSON.parse(JSON.stringify(value));
}

const fixtures = [
  ['', 'empty text'],
  ['# A heading\n\nText with **strong**, *emphasis*, and `code`.', 'basic Markdown'],
  ['| left | right |\n| :--- | ---: |\n| A | B |\n\n- [x] done\n- [ ] pending\n\n~~gone~~ https://example.com', 'GFM'],
  ['A note[^a].\n\n[^a]: Footnote with **formatting**.', 'footnotes'],
  ['> quoted\n>\n> - outer\n>   - nested\n\n---\n\n1. first\n2. second', 'nested blocks'],
  ['```js\nconst message = "hello";\nconsole.log(message);\n```', 'highlighted code'],
  ['```madeuplanguage\nconst message = "hello";\n```', 'unknown language'],
  ['```js {1,3}\nconst a = 1;\nconst b = 2;\nconst c = 3;\n```', 'highlighted lines'],
  ['A formula `KaTeX:x^2 + y^2 = z^2`.', 'inline formula'],
  ['```katex\n\\frac{a}{b} + \\sqrt{c}\n```', 'block formula'],
  ['```katex\n\\unknowncommand{x}\n```\n\nStill here.', 'invalid formula'],
  ['<details><summary>More</summary>\n\n**inside**\n\n</details>', 'raw HTML'],
  ['<div style="color:red"><em>HTML</em> &amp; text</div>\n\nAfter.', 'HTML entities'],
  ['# 中文与 emoji 📝\r\n\r\n第一行 **粗体**\r\n第二行 😀\r\n', 'Unicode and CRLF'],
  ['\uFEFF# BOM\n\nTrailing slash \\', 'BOM and trailing slash'],
  ['[movie](https://example.com/demo.mp4)\n\n![image](https://example.com/a.png)', 'media defaults'],
  ['A [reference][id].\n\n[id]: https://example.com "Title"', 'reference link'],
];

// Non-formula snapshots remain from fb2fc1e. The three formula snapshots
// were reviewed with KaTeX 0.19.4 and its matching stylesheet. A baseline
// bundle must use that same KaTeX version for exact HTML comparisons.
const fixtureDigests = {
  "empty text": {
    "html": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "ast": "7be0b73a8704fed175ac64a13d20593da3e251808e117add29876ab845600e8a"
  },
  "basic Markdown": {
    "html": "39d726eda97669f80b50d8973105df10e10dae4598a55fdcbc602237cce71e7a",
    "ast": "020e79b44454daf27d4b953cd1be31a42ddbb7b9ae393bedf55b3ddd20d071c9"
  },
  "GFM": {
    "html": "1222c409f482a58c5c2dceb0e5367f569ae248f17a64be78fd1d6beed4fc9783",
    "ast": "d55e0ce0ec51ff5e676e52c142cea45b1c1c5bc304797956b6126d9ee45829bd"
  },
  "footnotes": {
    "html": "e531ee2750fb2f2b30b65d571c0e03b95a88a537ecbbf3e18bd7dea0c8183d85",
    "ast": "cd8862ab5257ab7e0600a34777b19a9f722565e1e980be82aae4c448fd95af1b"
  },
  "nested blocks": {
    "html": "dad60c0930ccd55e6df1e53931fa0b5875ad88844ca2b6f78a5e2fb15cacf896",
    "ast": "f662c9a5e818bc9de5126019101ef0d2c51fa488b2df4903413ed493262169a4"
  },
  "highlighted code": {
    "html": "3b8ef1a056794a4e049c05bd193ca3e40a85ebd190ee7e0608b2326997878ebb",
    "ast": "062f91c3e2324fc6d82a5369445400cb41a78f1ff576511f44ab34dd33b38774"
  },
  "unknown language": {
    "html": "13c4de1912956ffb542bdeefbd06382aa77ce7192fecc8f8ba36264cf45962d0",
    "ast": "9cd777ff0dc043ba073a0fcdcc2dc962cabfa11dd7086487a1dc652d20384fbd"
  },
  "highlighted lines": {
    "html": "bb798d493a5bddbca10901bea6a3dfd10c51f5953ed73a9f3249551b95b331e8",
    "ast": "585eb9f5cf18c6e9c99d793cb3b0840128fbf0d5e28b1ec6b020e952c2569529"
  },
  "inline formula": {
    "html": "7a2da3cb5744c0475ffaad7733afca7f8848078f94740d73680cc1ee5fda1e3c",
    "ast": "4bc6bf613fe925efff9c1e6867efe395dcfbbd3a1de58946a82147a64ad459e5"
  },
  "block formula": {
    "html": "2d8746e5437cbd93bb152c7229aa6c41d7fd5cb3a07de140f54a9d606737eaa4",
    "ast": "ab0b8ccda4228d52a9f51271a2ac8a18a2ee783f8734667eb9f818fa85121f39"
  },
  "invalid formula": {
    "html": "35cd93317f9a39096a15c2bfceb65a9b726af0b0bf1f8d47cad2e35b12b187e7",
    "ast": "f75bc9d88aa65d157abc1e8b9be38717fe4136e448b33b9b72b87d6312032470"
  },
  "raw HTML": {
    "html": "2afaccfbea612e890a247f5afea0ee22183db6f0d3d9ae5c5d78f25c62711362",
    "ast": "5ab88ea1e2d35eb5abe59dc5ce6b37cd596aafb47664260fc52b03d96900dd2b"
  },
  "HTML entities": {
    "html": "b4b090408daaf92fb11182c09ad25e158271176f8aa2c4846d581624acf82c34",
    "ast": "545f70c2b2a0200e03112a00584bd6564a6709c74914791a4c7aa7f62a787cb0"
  },
  "Unicode and CRLF": {
    "html": "d0378de7c18aff35b09aef8738938d3a206b36ba422ae70718ee1533a7f251ac",
    "ast": "06f6eee737e9ac5882c26759ed01bda742732989963deef6791d1f205e7b7ac6"
  },
  "BOM and trailing slash": {
    "html": "a859aa2ee5b5e0752dafdb7f67ed6cbc142fccf78ebfd9d8fc98130ef7fed8ba",
    "ast": "6d6ba7691a6da7ac171f6b946b790fa904cb0c6ad0a93dc5720a9b3c207eec7e"
  },
  "media defaults": {
    "html": "e6c3e86dbe1c388e030f4b3c5a5063661df72dc769af43133734ab491eafcabd",
    "ast": "f1c2961589d6dd33df830047eb5a0f9c75110531a200e159f705f3f9089efd89"
  },
  "reference link": {
    "html": "c50c3d235d21d79fa95dcde9761a2c4fa590865c5a4dcab0fbba73d587de5d62",
    "ast": "355b5fbbb9699fa26a96bc6b5f5e7caeff2f915835c6be4a61ef9089ee172e71"
  }
};

const digest = value => createHash('sha256').update(value).digest('hex');

function compare(source, options = () => ({})) {
  const actual = candidate.api.default(source, options());
  if (baseline) {
    const expected = baseline.api.default(source, options());
    assert.equal(actual, expected);
  }
  return actual;
}

test('browser exports and getCodeString stay compatible', () => {
  assert.equal(typeof candidate.api.getCodeString, 'function');
  assert.equal(candidate.api.getCodeString([
    { type: 'text', value: 'first\n' },
    { type: 'element', tagName: 'span', children: [{ type: 'text', value: 'second' }] },
  ]), 'first\nsecond');
  assert.equal(candidate.api.default(), '');
});

for (const [source, name] of fixtures) {
  test(`renders ${name}${baseline ? ' exactly like the previous bundle' : ''}`, () => {
    const output = compare(source);
    assert.equal(digest(output), fixtureDigests[name].html, `${name} HTML changed`);
    const ast = sourcePositions(candidate.api, source);
    assert.equal(digest(JSON.stringify(ast)), fixtureDigests[name].ast, `${name} AST or positions changed`);
    if (baseline) assert.deepEqual(ast, sourcePositions(baseline.api, source));
  });
}

test('GFM, code highlighting, and math remain enabled', () => {
  const gfm = compare(fixtures[2][0]);
  assert.match(gfm, /<table>/);
  assert.match(gfm, /type="checkbox"/);
  assert.match(gfm, /<del>gone<\/del>/);
  assert.match(gfm, /href="https:\/\/example.com"/);
  const code = compare(fixtures[5][0]);
  assert.match(code, /class="token /);
  assert.match(code, /line-number/);
  assert.match(compare(fixtures[8][0]), /class="katex"/);
  assert.match(compare(fixtures[9][0]), /class="katex-display"/);
});

function visit(node, callback, parent) {
  callback(node, parent);
  for (const child of node.children || []) visit(child, callback, node);
}

function sourcePositions(api, source) {
  const positions = [];
  const tree = api.default(source, {
    hastNode: true,
    rewrite(node, index, parent) {
      if (node.position) positions.push({
        type: node.type,
        tagName: node.tagName,
        index,
        parentType: parent?.type,
        position: json(node.position),
      });
    },
  });
  assert.equal(tree.type, 'root');
  return { tree: json(tree), positions };
}

test('HAST and source offsets retain the original line coordinates', () => {
  const source = '# Title\n\n中文 **bold** 😀\n\n```js\nlet n = 1;\n```';
  const actual = sourcePositions(candidate.api, source);
  const heading = actual.positions.find(node => node.tagName === 'h1');
  const paragraph = actual.positions.find(node => node.tagName === 'p');
  assert.deepEqual(heading.position, {
    start: { line: 1, column: 1, offset: 0 },
    end: { line: 1, column: 8, offset: 7 },
  });
  assert.equal(paragraph.position.start.line, 3);
  assert.equal(source.slice(paragraph.position.start.offset, paragraph.position.end.offset), '中文 **bold** 😀');
  assert.equal(heading.parentType, 'root');
  if (baseline) assert.deepEqual(actual, sourcePositions(baseline.api, source));
});

function hooks(api) {
  const events = [];
  let rehypeShape;
  const output = api.default('# Heading\n\nBody **bold**.', {
    remarkPlugins: [function customRemark() {
      return tree => {
        events.push('remark');
        tree.children[0].depth = 2;
      };
    }],
    rehypePlugins: [function customRehype() {
      return tree => {
        events.push('rehype');
        visit(tree, node => {
          if (node.tagName === 'p') node.properties['data-custom'] = 'kept';
        });
      };
    }],
    filterPlugins(stage, plugins) {
      events.push(`filter:${stage}`);
      if (stage === 'rehype') {
        const first = plugins[0];
        rehypeShape = {
          firstIsTuple: Array.isArray(first),
          highlighterOptions: json(first[1]),
          videoCount: plugins.filter(plugin => typeof plugin?.[1]?.test === 'function').length,
        };
      }
      return plugins;
    },
    rewrite(node, index, parent) {
      if (node.tagName === 'p') {
        events.push('rewrite');
        assert.equal(parent.type, 'root');
        assert.equal(typeof index, 'number');
        node.properties.id = 'rewritten';
      }
    },
  });
  return { output, events, rehypeShape };
}

test('custom plugins, rewrite, and plugin filtering keep their execution order', () => {
  const actual = hooks(candidate.api);
  assert.deepEqual(actual.events, ['filter:remark', 'filter:rehype', 'remark', 'rehype', 'rewrite']);
  assert.deepEqual(actual.rehypeShape, {
    firstIsTuple: true,
    highlighterOptions: { ignoreMissing: true, showLineNumbers: true },
    videoCount: 1,
  });
  assert.match(actual.output, /^<h2>Heading<\/h2>/);
  assert.match(actual.output, /<p data-custom="kept" id="rewritten">/);
  if (baseline) assert.deepEqual(actual, hooks(baseline.api));
});

function previewOptions() {
  const codeText = node => node.value || (node.children || []).map(codeText).join('');
  return {
    filterPlugins(stage, plugins) {
      if (stage !== 'rehype') return plugins;
      const [highlight, ...others] = plugins;
      const long = [];
      const hide = () => tree => visit(tree, node => {
        if (node.tagName === 'pre' && codeText(node).replace(/\n$/, '').split('\n').length > 1000) {
          node.tagName = 'long-pre';
          long.push(node);
        }
      });
      const show = () => () => long.forEach(node => { node.tagName = 'pre'; });
      return [hide, highlight, show, ...others.filter(plugin => !plugin[1]?.test)];
    },
    katexOptions: { macros: { '\\RR': '\\mathbb{R}' } },
  };
}

test('the preview can skip video conversion and highlighting of long code', () => {
  const media = compare('[movie](https://example.com/demo.mp4)', previewOptions);
  assert.match(media, /<a href="https:\/\/example.com\/demo.mp4">movie<\/a>/);
  assert.doesNotMatch(media, /<video/);
  const short = compare('```js\nconst n = 1;\n```', previewOptions);
  assert.match(short, /class="token /);
  const long = compare('```js\n' + 'const n = 1;\n'.repeat(1001) + '```', previewOptions);
  assert.doesNotMatch(long, /class="token /);
  assert.match(long, /<pre/);
  assert.match(compare('`KaTeX:\\RR`', previewOptions), /class="katex"/);
});

test('showLineNumbers and additional plugins remain configurable', () => {
  const output = compare('```js\nconst n = 1;\n```', () => ({ showLineNumbers: false }));
  assert.doesNotMatch(output, /line-number/);
  assert.match(output, /class="token /);
  const plain = compare('```js\nconst n = 1;\n```', () => ({
    filterPlugins(stage, plugins) { return stage === 'rehype' ? plugins.slice(1) : plugins; },
  }));
  assert.doesNotMatch(plain, /class="token /);
});

test('the bundled formula stylesheet and WOFF2 fonts match the installed KaTeX', () => {
  const dist = katexDist;
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  const installed = JSON.parse(readFileSync(new URL('../package.json', dist)));
  assert.equal(installed.version, manifest.overrides.katex);
  const css = readFileSync(new URL('katex.css', resources), 'utf8');
  assert.match(css, /\.katex-base\b/);
  assert.match(css, /\.katex-strut\b/);
  const fonts = readdirSync(new URL('fonts/', resources)).filter(name => name.endsWith('.woff2'));
  assert.equal(fonts.length, 20);
  const urls = Array.from(css.matchAll(/url\(([^)]+)\)/g), match => match[1]);
  assert.deepEqual(urls.sort(), fonts.map(name => 'fonts/' + name).sort());
  for (const name of fonts) assert.deepEqual(readFileSync(new URL(`fonts/${name}`, resources)), readFileSync(new URL(`fonts/${name}`, dist)), name);
});

test('video classes keep their old shape without rewriting document classes', () => {
  const source = '<details class="kept"><summary>More</summary>Text</details>\n\n' +
    '[movie](https://example.com/demo.mp4)';
  function inspect(api) {
    const classes = [];
    const tree = api.default(source, {
      hastNode: true,
      rehypePlugins: [function inspectClasses() {
        return tree => visit(tree, node => {
          if (node.properties?.className) classes.push(json(node.properties.className));
        });
      }],
    });
    return { classes, tree: json(tree) };
  }
  const actual = inspect(candidate.api);
  assert.deepEqual(actual.classes, [
    ['kept'], 'octicon octicon-video', 'octicon octicon-device-camera-video', 'dropdown-caret',
  ]);
  if (baseline) assert.deepEqual(actual, inspect(baseline.api));
  const bare = compare('[movie](https://example.com/demo.mp4)', () => ({
    filterPlugins(stage, plugins) {
      return stage === 'rehype' ? plugins.map(plugin => typeof plugin?.[1]?.test === 'function' ?
        [plugin[0], { ...plugin[1], details: false }] : plugin) : plugins;
    },
  }));
  assert.match(bare, /^<video /);
  assert.doesNotMatch(bare, /<details/);
});

test('old WebKit can read the scripts and has what they call', () => {
  for (const name of readdirSync(resources, { recursive: true }).filter(name => name.endsWith('.js'))) {
    const script = readFileSync(new URL(name, resources), 'utf8');
    assert.doesNotThrow(() => parse(script, { ecmaVersion: 2021 }), name);
    // iOS 16.4 is the first that can read a lookbehind.
    assert.doesNotMatch(script, /\(\?<[=!]/, name);
  }
  const old = loadRenderer(candidatePath, 'delete Object.hasOwn; delete Array.prototype.at; delete String.prototype.at; delete Array.prototype.findLast; delete globalThis.structuredClone;');
  test.after(() => old.dom.window.close());
  for (const [source, name] of fixtures) {
    assert.equal(old.api.default(source), candidate.api.default(source), name);
  }
});

test('addresses are links only after a character that allows them', () => {
  for (const [source, links] of [
    ['www.example.com https://example.com/a_(b)). xhttps://example.com', ['http://www.example.com', 'https://example.com/a_(b)']],
    ['网址https://example.com/a，a@example.com', ['https://example.com/a，a@example.com']],
    ['邮箱a@example.com，b@example.com。', ['mailto:a@example.com', 'mailto:b@example.com']],
    ['，mailto:a@example.com，xmpp:b@example.com/c', ['mailto:a@example.com', 'mailto:b@example.com']],
    ['mailto:a@example.com_ (a@example.com) 😀a@example.com', ['mailto:a@example.com', 'mailto:a@example.com']]
  ]) {
    const found = Array.from(candidate.api.default(source).matchAll(/href="([^"]*)"/g), ([, link]) => decodeURI(link));
    assert.deepEqual(found, links, source);
  }
  const start = performance.now();
  candidate.api.default('x'.repeat(100_000) + ' ' + 'a@b '.repeat(10_000));
  assert.ok(performance.now() - start < 5000);
});

test('the README lists each direct renderer dependency at its pinned version', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const table = readme.split('| Stage | Direct dependencies |')[1].split('\n\n')[0];
  const versions = table.matchAll(/`([^`]+)`(?:\]\([^)]+\))? ([\w.+-]+)/g);
  const documented = Object.fromEntries(Array.from(versions, ([, name, version]) => [name, version]));
  assert.deepEqual(documented, manifest.dependencies, 'Update the renderer dependency table in README.md');
});

test('the preview keeps text around malformed tags and filters untrusted markup', () => {
  // Exercise the real page scripts through main.js, before the layout observers.
  const page = new JSDOM(readFileSync(new URL('index.html', resources), 'utf8'), {
    url: 'markdown-preview://preview/index.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  try {
    const { document, EventTarget } = page.window;
    document.fonts = new EventTarget(); // jsdom has no FontFaceSet.
    const context = page.getInternalVMContext();
    for (const { src } of document.scripts) {
      const name = new URL(src).pathname.slice(1);
      const path = name === 'markdown.min.js' ? candidatePath : new URL(name, resources);
      new Script(readFileSync(path, 'utf8'), { filename: name }).runInContext(context);
      if (name === 'main.js') break;
    }
    const render = new Script('markdownPage.render').runInContext(context);
    const root = document.getElementById('__markdown_preview__');
    const shown = () => root.textContent.replace(/\s+/g, ' ').trim();
    render('<select><title></select></title> one\n\ntwo');
    assert.equal(shown(), '<select> one two');
    render('one **<textarea>**<title></textarea> two\n\nthree');
    assert.equal(shown(), 'one <title> two three');
    render('one *<title>*<b>bold</b></title> two\n\nthree');
    assert.equal(shown(), 'one <b>bold</b> two three');
    assert.equal(root.querySelector('b'), null);
    render('one **<textarea>**<q title="&amp;"/></textarea> two\n\nthree');
    assert.equal(shown(), 'one <q title="&"/> two three');
    render('one **<textarea>**<img src="image.png"></textarea> two\n\nthree');
    assert.equal(shown(), 'one <img src="image.png"> two three');
    assert.equal(root.querySelector('img'), null);
    render('one **<style>**<title></style> two\n\nthree');
    assert.equal(shown(), 'one <title> two three');
    render('one <textarea><title></textarea> two\n\nthree');
    assert.equal(shown(), 'one two three');
    render('<script>hidden</script>\n\n**kept**');
    assert.equal(shown(), 'kept');
    assert.ok(root.querySelector('strong'));
    render('`KaTeX:\\href{https://example.com}{Link}`');
    assert.ok(root.querySelector('.katex'));
    assert.equal(root.querySelector('a'), null);
  } finally {
    page.window.close();
  }
});

// A deterministic corpus catches interactions between structures without adding
// network access, a second parser, or a stored copy of the previous bundle.
if (baseline) {
  test('deterministic mixed documents keep identical HTML and source positions', () => {
    let state = 0x51f15e;
    const next = limit => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % limit;
    };
    for (let index = 0; index < 48; index += 1) {
      const source = Array.from({ length: 2 + next(5) }, () => fixtures[next(fixtures.length)][0]).join('\n\n');
      assert.equal(candidate.api.default(source, previewOptions()), baseline.api.default(source, previewOptions()), `document ${index}`);
      assert.deepEqual(sourcePositions(candidate.api, source), sourcePositions(baseline.api, source), `positions ${index}`);
    }
  });
}
