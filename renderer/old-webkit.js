import { createHash } from 'node:crypto';

// Nothing in this build lowers the syntax of a dependency. WebKit cannot read a
// lookbehind before iOS 16.4, or may not read a class field in iOS 14.0, and a
// script it cannot read leaves every preview as plain text. Change the two
// modules that have them, without modifying installed packages.
const changes = [
  {
    path: '/mdast-util-gfm-autolink-literal/lib/index.js',
    hash: 'bb8ca3fc346d36d1bb92d79fcabbfe6dcc3ed2dc8536b3704983c3e271be62c3',
    edits: [
      [String.raw`/(?<![\da-z])(https?:\/\/|www(?=\.))([\w-]*\.[\w\-.]*)([^\t\n\r ]*)/gi`,
        String.raw`after(/([^\da-z])(https?:\/\/|www(?=\.))([\w-]*\.[\w\-.]*)([^\t\n\r ]*)/gi)`],
      [String.raw`/(?<![\w+\-.@])xmpp:([\w+\-.]+)@([\w-]+(?:\.[\w-]+)+)(\/(?:[\w\-/]|\.(?=[\dA-Za-z]))*)?/g`,
        String.raw`after(/([^\w+\-.@])xmpp:([\w+\-.]+)@([\w-]+(?:\.[\w-]+)+)(\/(?:[\w\-/]|\.(?=[\dA-Za-z]))*)?/g)`],
      [String.raw`/(?<![\w+\-.@])mailto:([\w+\-.]+)@([\w-]+(?:\.[\w-]+)+)/g`,
        String.raw`after(/([^\w+\-.@])mailto:([\w+\-.]+)@([\w-]+(?:\.[\w-]+)+)/g)`],
      [String.raw`/(?<![\w+\-.]|(?:^|[^\d@A-Za-z])(?:mailto|xmpp):)([\w+\-.]+)@([\w-]+(?:\.[\w-]+)+)/g`,
        String.raw`after(/([^\w+\-.])([\w+\-.]+)@([\w-]+(?:\.[\w-]+)+)/g, /[^\d@A-Za-z](?:mailto|xmpp):$/)`]
    ],
    // The first group of a pattern is the character before what it looks for.
    // Matching it, rather than checking it afterwards, keeps the search of one
    // very long word linear. The space stands for the start of the text.
    helper: `
function after(pattern, unwanted) {
  let value
  let padded
  return {
    flags: pattern.flags,
    global: true,
    lastIndex: 0,
    exec(input) {
      if (input !== value) {
        value = input
        padded = ' ' + input
      }
      pattern.lastIndex = this.lastIndex
      let match = pattern.exec(padded)
      // Eight characters hold the longest scheme and what comes before it.
      while (match && unwanted && unwanted.test(padded.slice(Math.max(0, match.index - 7), match.index + 1))) {
        pattern.lastIndex = match.index + 1
        match = pattern.exec(padded)
      }
      if (!match) {
        this.lastIndex = 0
        return null
      }
      // Without the space, the index is that of the second character.
      match[0] = match[0].slice(1)
      match.splice(1, 1)
      match.input = input
      this.lastIndex = match.index + match[0].length
      return match
    }
  }
}
`
  },
  {
    path: '/parse5/node_modules/entities/dist/decode.js',
    hash: '84447c68870d330d2d9f72fc6dd34fceeba9e2061339da0c24f5a645edf4ca88',
    edits: [
      ['class EntityDecoderBase {\n    emitCodePoint;\n    errors;\n', 'class EntityDecoderBase {\n'],
      ['    state = STATE_ENTITY_START;\n', ''],
      ['    consumed = 1;\n', ''],
      ['    result = 0;\n', ''],
      ['    decodeMode = DecodingMode.Strict;\n', ''],
      ['    replaceNumericCodePoint = replaceCodePoint;\n', ''],
      ['        this.emitCodePoint = emitCodePoint;\n        this.errors = errors;\n    }\n', `        this.state = STATE_ENTITY_START;
        this.consumed = 1;
        this.result = 0;
        this.decodeMode = DecodingMode.Strict;
        this.replaceNumericCodePoint = replaceCodePoint;
        this.emitCodePoint = emitCodePoint;
        this.errors = errors;
    }
`],
      ['    runLength = 0;\n', ''],
      ['    nameBuffer = new Uint8Array(32);\n', `    constructor(...values) {
        super(...values);
        this.runLength = 0;
        this.nameBuffer = new Uint8Array(32);
    }
`]
    ],
    helper: ''
  }
];

export function supportOldWebKit() {
  const left = new Set(changes);
  return {
    name: 'support-old-webkit',
    transform(source, id) {
      const change = changes.find(({ path }) => id.endsWith('/node_modules' + path));
      if (!change) return;
      if (createHash('sha256').update(source).digest('hex') !== change.hash) {
        this.error(`Review what old-webkit.js changes in this version of ${change.path}`);
      }
      left.delete(change);
      return change.edits.reduce((code, [from, to]) => {
        if (code.split(from).length !== 2) this.error(`Expected one ${from}`);
        return code.replace(from, () => to);
      }, source) + change.helper;
    },
    buildEnd(error) {
      if (!error && left.size) this.error('Expected both modules that old-webkit.js changes.');
    }
  };
}
