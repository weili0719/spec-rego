// L073-re2: the RE2 engine, Go's regexp syntax and leftmost-first matching (DESIGN.md "Leaves").
// Expected outcomes are OPA v1.23.0's (Go's regexp): leftmost-first preference, Go's flags (i, m, s,
// U; no x), ASCII Perl/POSIX classes, no backreferences or lookaround, and Go's parse messages.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';
import { compileRegex } from '../src/builtins/re2.js';

const run = (query) => rego({ query });
const value = (query) => JSON.parse(run(query))[0].expressions[0].value;

test('regex.match searches anywhere, leftmost-first', () => {
  assert.equal(value('regex.match("abc", "xabcy")'), true);
  assert.equal(value('regex.match("a|ab", "ab")'), true);
  assert.equal(value('regex.match("a+", "b")'), false);
  assert.equal(value('regex.match("", "abc")'), true);
  assert.equal(value('regex.match("^abc$", "abc")'), true);
  assert.equal(value('regex.match("^abc$", "xabc")'), false);
});

test('anchors and boundaries are Go\'s', () => {
  assert.equal(value('regex.match("a$", "a\\n")'), false);
  assert.equal(value('regex.match("(?m)a$", "a\\n")'), true);
  assert.equal(value('regex.match("^b", "a\\nb")'), false);
  assert.equal(value('regex.match("(?m)^b", "a\\nb")'), true);
  assert.equal(value('regex.match("\\\\bfoo\\\\b", "a foo b")'), true);
  assert.equal(value('regex.match(".", "\\n")'), false);
  assert.equal(value('regex.match("(?s).", "\\n")'), true);
});

test('classes, escapes and flags', () => {
  assert.equal(value('regex.match("[a-c]+", "abcba")'), true);
  assert.equal(value('regex.match("[^a-c]+", "xyz")'), true);
  assert.equal(value('regex.match("\\\\d{3}-\\\\d{4}", "call 555-1234")'), true);
  assert.equal(value('regex.match("[[:alpha:]]+", "123abc")'), true);
  assert.equal(value('regex.match("(?i)abc", "AbC")'), true);
  assert.equal(value('regex.match("(?i)[k]", "K")'), true);
  assert.equal(value('regex.match("\\\\p{Lu}+", "abCD")'), true);
  assert.equal(value('regex.match("\\\\Qa+b\\\\E", "a+b")'), true);
  assert.equal(value('regex.match("a{2,3}?", "aaaa")'), true);
});

test('regex.is_valid', () => {
  assert.equal(value('regex.is_valid("a+")'), true);
  assert.equal(value('regex.is_valid("[")'), false);
  assert.equal(value('regex.is_valid("(?=a)b")'), false);
});

test('a pattern Go refuses is Go\'s parse message', () => {
  const bad = (pattern, message) => assert.throws(
    () => run(`regex.match(${JSON.stringify(pattern)}, "x")`),
    (err) => err.code === 'eval_builtin_error' && err.message === `regex.match: ${message}`,
  );
  bad('[', 'error parsing regexp: missing closing ]: `[`');
  bad('(', 'error parsing regexp: missing closing ): `(`');
  bad('a{2,1}', 'error parsing regexp: invalid repeat count: `{2,1}`');
  bad('(?=a)b', 'error parsing regexp: invalid or unsupported Perl syntax: `(?=`');
  bad('\\1', 'error parsing regexp: invalid escape sequence: `\\1`');
  bad('*a', 'error parsing regexp: missing argument to repetition operator: `*`');
});

test('compileRegex exec: leftmost-first with captures', () => {
  const match = compileRegex('(a+)(a+)').exec('aaa');
  assert.deepEqual([match.index, match.end, match.text], [0, 3, 'aaa']);
  assert.deepEqual(match.groups.map((g) => g.text), ['aa', 'a']);
  assert.deepEqual(compileRegex('(a+?)(a+)').exec('aaa').groups.map((g) => g.text), ['a', 'aa']);
  assert.deepEqual(compileRegex('(a)|(b)').exec('b').groups.map((g) => g?.text ?? null), [null, 'b']);
  assert.equal(compileRegex('(?P<word>\\w+)').groupNames[0], 'word');
  assert.equal(compileRegex('z+').exec('abc'), null);
  assert.equal(compileRegex('a+').exec('baaa', 2).index, 2);
  assert.throws(() => compileRegex('['), (err) => err.code === 'eval_builtin_error'
    && err.message === 'error parsing regexp: missing closing ]: `[`');
});
