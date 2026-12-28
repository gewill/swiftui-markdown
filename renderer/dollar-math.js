import remarkMath from 'remark-math';

// Reject ambiguous prices and prose in the tokenizer. Markdown can then
// still parse emphasis, links and later formulas in the original text.
function looksLikeMath(value, inline) {
  const text = value.trim();
  if (!/[\p{L}\p{N}\\]/u.test(text) || text.includes('`')) return false;
  if (inline && (/^[\d.,% ]+$/.test(text) || text.includes(']('))) return false;
  if (/\\[a-z{}|,;:! \\]/i.test(text)) return true;
  if (/[、。！，：；？]|[a-z]{2}[,.]?\s+[*_]*[a-z]{2}/i.test(text)) return false;
  return !/[a-z]{4,}|[\u3400-\u9fff]/i.test(text) || /[\^_={}+<>|/*±×÷\u2200-\u22ff-]/.test(text);
}

// Parse the delimiters in Markdown itself, so code and source positions retain
// their meaning. An unfinished block must not hide the rest of the document.
export function dollarMath() {
  remarkMath.call(this, { singleDollarTextMath: false });
  const extensions = this.data('micromarkExtensions');
  const extension = extensions[extensions.length - 1];
  const flow = extension.flow?.[36];
  const text = extension.text?.[36];
  if (flow?.name !== 'mathFlow' || text?.name !== 'mathText') {
    throw new Error('Review the dollar formula tokenizer for this remark-math version.');
  }
  // Image labels become plain alt text before tree transforms run. Keep
  // their original delimiters instead of flattening a formula to its TeX.
  const readers = this.data('fromMarkdownExtensions');
  const exit = readers[readers.length - 1].exit;
  const finish = exit.mathText;
  exit.mathText = function (token) {
    const math = this.stack[this.stack.length - 2];
    finish.call(this, token);
    if (this.stack.some(node => node.type === 'image')) math.value = this.sliceSerialize(token);
  };
  extension.text[36] = {
    ...text,
    tokenize(effects, ok, nok) {
      const previous = String.fromCharCode(this.previous);
      if (/[\w`/$]/.test(previous)) return nok;
      return text.tokenize.call(this, effects, code => {
        const raw = this.sliceSerialize(this.events[this.events.length - 1][1]);
        if (raw.startsWith('$$$') || /[\w`$]/.test(String.fromCharCode(code))) return nok(code);
        return looksLikeMath(raw.slice(2, -2), true) ? ok(code) : nok(code);
      }, nok);
    }
  };
  // A display delimiter is exactly two dollars alone on its line. In
  // particular, prose such as $$open must not start a flow candidate that
  // repeatedly scans the rest of a document looking for a closing fence.
  const opening = {
    tokenize(effects, ok, nok) {
      let dollars = 0;
      return sequence;
      function sequence(code) {
        if (code === 36) {
          dollars += 1;
          effects.consume(code);
          return sequence;
        }
        return dollars === 2 ? trailing(code) : nok(code);
      }
      function trailing(code) {
        if (code === 32 || code === -2 || code === -1) {
          effects.consume(code);
          return trailing;
        }
        return code === null || code < -2 ? ok(code) : nok(code);
      }
    }
  };
  // If a pair surrounds prose, its closing line belongs to that prose.
  // Do not let it break the paragraph or open the next formula instead.
  const literalClose = new WeakMap();
  extension.flow[36] = {
    ...flow,
    tokenize(effects, ok, nok) {
      if (literalClose.get(this.parser) === this.now().offset) return nok;
      const start = this.events.length;
      const native = () => flow.tokenize.call(this, effects, code => {
        if (this.interrupt) return ok(code);
        const exits = this.events.slice(start).filter(event => event[0] === 'exit');
        const fences = exits.filter(event => event[1].type === 'mathFlowFenceSequence');
        if (fences.length !== 2 || this.sliceSerialize(fences[1][1]) !== '$$') return nok(code);
        const value = exits.filter(event => event[1].type === 'mathFlowValue')
          .map(event => this.sliceSerialize(event[1])).join('\n');
        if (!value || looksLikeMath(value, false)) return ok(code);
        literalClose.set(this.parser, fences[1][1].start.offset);
        return nok(code);
      }, nok);
      return effects.check(opening, code => native()(code), nok);
    }
  };
  return (tree, file) => {
    const source = String(file).replace(/^\uFEFF/, '');
    function visit(node) {
      if (node.type === 'linkReference' && node.referenceType === 'shortcut') {
        node.children = node.children.map(child => child.type === 'inlineMath' ?
          literal(child.position, source) : child);
      }
      // Give the generated code its original position. Scroll annotations are
      // collected before the math plugin replaces it with a formula.
      if (node.type === 'paragraph' && node.children.length === 1 && node.children[0].type === 'inlineMath') {
        node.children[0].data.hProperties.className = ['language-math', 'math-display'];
      }
      if (node.type === 'math') {
        node.data.hName = 'div';
        node.data.hChildren[0].position = node.position;
      }
      node.children?.forEach(visit);
    }
    visit(tree);
  };
}

function literal(position, source) {
  return { type: 'text', value: source.slice(position.start.offset, position.end.offset), position };
}

// Only the HTML parser knows which text is inside raw <code> elements.
export function keepLiteralCode() {
  return (tree, file) => {
    const source = String(file).replace(/^\uFEFF/, '');
    function visit(node, inCode) {
      if (inCode && node.tagName === 'code' && node.position &&
          source.startsWith('$$', node.position.start.offset)) return literal(node.position, source);
      if (node.children) {
        const inside = inCode || node.tagName === 'code' || node.tagName === 'pre';
        for (let i = 0; i < node.children.length; i++) node.children[i] = visit(node.children[i], inside);
      }
      return node;
    }
    visit(tree, false);
  };
}
