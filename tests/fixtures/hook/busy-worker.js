// A redaction worker stuck in synchronous code, bounded so a missing terminate() cannot hang the suite forever.
const until = Date.now() + 60_000;
while (Date.now() < until) { /* busy */ }
