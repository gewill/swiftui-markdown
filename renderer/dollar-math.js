import remarkMath from 'remark-math';

// Parse the delimiters in Markdown itself, so code and source positions retain
// their meaning. An unfinished block must not hide the rest of the document.
export function dollarMath() {
  remarkMath.call(this, { singleDollarTextMath: false });
  const extensions = this.data('micromarkExtensions');
  const extension = extensions[extensions.length - 1];
  const flow = extension.flow?.[36];
  if (flow?.name !== 'mathFlow' || typeof flow.tokenize !== 'function') {
    throw new Error('Review the dollar formula tokenizer for this remark-math version.');
  }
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
  extension.flow[36] = {
    ...flow,
    tokenize(effects, ok, nok) {
      const start = this.events.length;
      const native = () => flow.tokenize.call(this, effects, code => {
        const fences = this.events.slice(start).filter(event => event[0] === 'exit' && event[1].type === 'mathFlowFenceSequence');
        return this.interrupt || (fences.length > 1 && this.sliceSerialize(fences[1][1]) === '$$') ? ok(code) : nok(code);
      }, nok);
      return effects.check(opening, code => native()(code), nok);
    }
  };
  return tree => {
    function visit(node) {
      // Give the generated code its original position. Scroll annotations are
      // collected before the math plugin replaces it with a formula.
      if (node.type === 'math') {
        node.data.hName = 'div';
        node.data.hChildren[0].position = node.position;
      }
      node.children?.forEach(visit);
    }
    visit(tree);
  };
}
