// The renderer quotes the document when it reports a problem, and a formula can
// print whatever it likes. None of that belongs in a log.
for (const name of ['debug', 'error', 'info', 'log', 'trace', 'warn']) console[name] = () => {};
