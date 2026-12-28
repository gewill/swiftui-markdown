import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Script } from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';
import { unified } from 'unified';
import parse from 'remark-parse';
import { dollarMath } from '../dollar-math.js';

const resources = new URL('../../Sources/Markdown/Resources/web.bundle/', import.meta.url);
const dom = new JSDOM('<!doctype html><div id="__markdown_preview__"></div>', {
  url: 'https://preview.invalid/', runScripts: 'outside-only', virtualConsole: new VirtualConsole()
});
new Script(readFileSync(new URL('markdown.min.js', resources), 'utf8')).runInContext(dom.getInternalVMContext());
const render = source => dom.window.markdown.default(source, { dollarFormulas: true });
test.after(() => dom.window.close());

test('dollar formulas are opt-in and leave single dollars and code alone', () => {
  const plain = 'cost $5 and $10, `$$code$$` and \\$$escaped$$';
  assert.equal(render(plain), dom.window.markdown.default(plain));
  assert.ok(!dom.window.markdown.default('$$x$$').includes('katex'));
  assert.ok(render('before $$x_1$$ after').includes('katex'));
  assert.ok(render('$$\nx_1\n$$\n\nnext').includes('katex-display'));
  assert.ok(render('$$x$$\nnext').endsWith('next</p>'));
  assert.ok(!render('https://e.org/$$id$$ [go](https://e.org/$$id$$)').includes('katex'));
  assert.ok(render('$$\nx\n$$\n## after').endsWith('<h2>after</h2>'));
  assert.ok(render('$$\nx\n$$\n\n$$\nunfinished\n\n# kept').endsWith('<h1>kept</h1>'));
});

test('an unfinished dollar block keeps following Markdown readable', () => {
  for (const source of ['$$\n\n## after\n\n**kept**', '> $$\n> x\n\n## after\n\n**kept**']) {
    const html = render(source);
    assert.ok(html.includes('$$'));
    assert.ok(html.includes('<h2>after</h2>'));
    assert.ok(html.includes('<strong>kept</strong>'));
    assert.ok(!html.includes('katex'));
  }
  assert.ok(render('before $$x\n\n## after').includes('<h2>after</h2>'));
});

test('math uses the original Markdown coordinates in lists and blockquotes', () => {
  const parser = unified().use(parse).use(dollarMath);
  for (const source of ['start\n\n$$\nx\n$$\n\nend', '> $$\n> x\n> $$', '- $$\n  x\n  $$']) {
    const tree = parser.runSync(parser.parse(source));
    const find = node => node.type === 'math' ? node : node.children?.map(find).find(Boolean);
    const math = find(tree);
    assert.ok(math);
    assert.equal(math.position.start.offset, source.indexOf('$$'));
    assert.equal(math.position.end.offset, source.lastIndexOf('$$') + 2);
    assert.deepEqual(math.data.hChildren[0].position, math.position);
    assert.equal(math.data.hName, 'div');
  }
});

test('dollar documents are never cut across a display formula', () => {
  const context = {};
  const cuts = new Script(readFileSync(new URL('blocks.js', resources), 'utf8') + '\nmarkdownCuts').runInNewContext(context);
  assert.equal(cuts('before\n\n$$\nx\n\ny\n$$\n\nafter'), null);
  assert.equal(cuts('> $$\n> x\n> $$'), null);
  assert.ok(Array.isArray(cuts('before $$x$$\n\nafter')));
  assert.ok(Array.isArray(cuts('before\n\nafter')));
});

test('repeated dollar prose and standalone delimiters remain practical', () => {
  for (const count of [1000, 10000]) {
    const source = '$$open\n\n'.repeat(count) + '## after\n\n**kept**';
    const start = performance.now();
    const html = render(source);
    assert.ok(html.includes('<h2>after</h2>'));
    assert.ok(html.includes('<strong>kept</strong>'));
    assert.ok(performance.now() - start < 2000);
  }
  assert.ok(render('$$open\n\n> $$\n> x\n> $$\n\n## after').includes('katex-display'));
  const parser = unified().use(parse).use(dollarMath);
  const start = performance.now();
  const repeated = parser.parse('$$\n'.repeat(10000));
  assert.equal(repeated.children.filter(node => node.type === 'math').length, 5000);
  assert.ok(performance.now() - start < 2000);
});
