import assert from 'node:assert/strict';

// The WEG documentation standard: exactly these frontmatter keys, in this order, and one Diátaxis kind per doc.
export const FRONTMATTER_KEYS = ['type', 'doc_kind', 'title', 'description', 'tags'];

/** Asserts that `text` starts with the WEG frontmatter and that its doc_kind is `docKind`. */
export function assertDocFrontmatter(name, text, docKind) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, `${name} starts with frontmatter`);
  const keys = match[1].split('\n').map((line) => line.split(':')[0]);
  assert.deepEqual(keys, FRONTMATTER_KEYS, `${name} has exactly the WEG frontmatter keys`);
  assert.ok(match[1].includes(`doc_kind: ${docKind}`), `${name} is a ${docKind} doc`);
}
