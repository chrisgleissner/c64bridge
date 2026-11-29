import test from 'node:test';
import assert from 'node:assert/strict';
import { checkClaims } from '../lib/claims.mjs';

const context = {
  readText(file) {
    if (file === 'throws') throw new Error('unavailable');
    return 'A title\nwith   several\tspaces.';
  },
  facts: { release: { version: '2.1', approved: true, draft: false } },
  captions: [],
};

test('file evidence matches content after whitespace runs collapse', () => {
  const claims = [{
    id: 'release-title',
    text: 'Release title',
    evidence: [{ file: 'notes.md', pattern: 'title with several spaces' }],
  }];

  assert.deepEqual(checkClaims(claims, context), []);
});

test('file evidence fails when the pattern is absent or reading throws', () => {
  const claims = [
    { id: 'absent', text: 'No match', evidence: [{ file: 'notes.md', pattern: 'not present' }] },
    { id: 'unreadable', text: 'Unreadable', evidence: [{ file: 'throws', pattern: 'anything' }] },
  ];

  assert.deepEqual(checkClaims(claims, context), [
    'Claim absent has unsupported evidence',
    'Claim unreadable has unsupported evidence',
  ]);
});

test('fact evidence requires an existing dotted path and truthy value unless equals is supplied', () => {
  const claims = [
    { id: 'approved', text: 'Approved', evidence: [{ fact: 'release.approved' }] },
    { id: 'version', text: 'Version', evidence: [{ fact: 'release.version', equals: '2.1' }] },
    { id: 'wrong-equals', text: 'Wrong version', evidence: [{ fact: 'release.version', equals: '3.0' }] },
    { id: 'false-value', text: 'Draft status', evidence: [{ fact: 'release.draft' }] },
    { id: 'missing-path', text: 'Missing', evidence: [{ fact: 'release.missing.value' }] },
  ];

  assert.deepEqual(checkClaims(claims, context), [
    'Claim wrong-equals has unsupported evidence',
    'Claim false-value has unsupported evidence',
    'Claim missing-path has unsupported evidence',
  ]);
});

test('claims with no evidence fail', () => {
  assert.deepEqual(checkClaims([{ id: 'empty', text: 'Unsupported', evidence: [] }], context), [
    'Claim empty has no evidence',
  ]);
});

test('captions with digits or fact placeholders need an exact claim text match', () => {
  const claims = [
    { id: 'edition', text: 'Version 2.1', evidence: [{ fact: 'release.version', equals: '2.1' }] },
    { id: 'template', text: 'Build {facts.release.version}', evidence: [{ fact: 'release.version' }] },
  ];
  const captions = [
    'Version 2.1',
    'Build {facts.release.version}',
    'Unsubstantiated 9',
    'Unsubstantiated {facts.other}',
    'An ordinary caption',
  ];

  assert.deepEqual(checkClaims(claims, { ...context, captions }), [
    'Caption "Unsubstantiated 9" has no matching claim',
    'Caption "Unsubstantiated {facts.other}" has no matching claim',
  ]);
});
