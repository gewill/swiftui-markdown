import { createHash } from 'node:crypto';

// hast-util-raw 9.2.1 pairs with parse5 8.1.1 and flushes HTML tokens correctly.
// Its whitespace splitting also moves table newlines and drops empty text
// nodes in highlighted code. Preserve the 9.1.0 text token behavior only,
// without downgrading the HTML parser or modifying installed packages.
export function preserveTextTokens() {
  let applied = false;
  return {
    name: 'preserve-text-tokens',
    transform(source, id) {
      if (!id.endsWith('/node_modules/hast-util-raw/lib/index.js')) return;
      const hash = createHash('sha256').update(source).digest('hex');
      if (applied || hash !== 'a3f6f3c57d7d084641a5f29e446022ea8eb123305fe8c492b3f4a6bff60b9d64') {
        this.error('Review the text token compatibility change for this hast-util-raw version.');
      }
      const start = source.indexOf('  const location = createParse5Location(node)', source.indexOf('function text(node, state)'));
      const end = source.indexOf('\n}', start);
      if (start < 0 || end < 0) this.error('Unable to locate the text tokenizer.');
      applied = true;
      return source.slice(0, start) + `  const token = {
    type: Token.TokenType.CHARACTER,
    chars: node.value,
    location: createParse5Location(node)
  }
  state.parser.currentToken = token
  state.parser._processToken(token)` + source.slice(end);
    },
    buildEnd(error) {
      if (!error && !applied) this.error('Expected one hast-util-raw text tokenizer.');
    }
  };
}
