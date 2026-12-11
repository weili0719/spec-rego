// L018-ref-heads: general ref heads (DESIGN.md "Rules and documents"). Expected outcomes are
// OPA v1.23.0's: the nested document a ref head builds, demand-driven reading, and the conflicts.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (body, query, extra = {}) => rego({ modules: [`package test\n${body}\n`], query, ...extra });
const bound = (text, value) =>
  `[{"bindings":{"x":${value}},"expressions":[{"text":${JSON.stringify(text)},"value":true}]}]`;
const conflict = (err) => err.code === 'eval_conflict_error' && err.message === 'object keys must be unique';

test('variables anywhere in a head build the nested document', () => {
  const body = 'p.q[x].r := i if x := ["a", "b"][i]';
  assert.equal(run(body, 'data.test.p = x'), bound('data.test.p = x', '{"q":{"a":{"r":0},"b":{"r":1}}}'));
  assert.equal(run(body, 'data.test.p.q.b.r = x'), bound('data.test.p.q.b.r = x', '1'));
  const deep = 'p[q][r] := i if { q := ["a", "b"][i]; r := "s" }';
  assert.equal(run(deep, 'data.test.p = x'), bound('data.test.p = x', '{"a":{"s":0},"b":{"s":1}}'));
  const input = 'p[input.k].r := input.v';
  assert.equal(
    run(input, 'data.test.p = x', { input: '{"k":"a","v":3}' }),
    bound('data.test.p = x', '{"a":{"r":3}}'),
  );
});

test('contains under a variable segment is a set leaf', () => {
  const body = 'p[q] contains r if { q := ["a", "b"][_]; r := ["x", "y"][_] }';
  assert.equal(run(body, 'data.test.p = x'), bound('data.test.p = x', '{"a":["x","y"],"b":["x","y"]}'));
  assert.equal(run(body, 'data.test.p.a.x = x'), bound('data.test.p.a.x = x', '"x"'));
  const deep = 'p[q].r contains "x" if q := "a"\np.a.r contains "y"';
  assert.equal(run(deep, 'data.test.p = x'), bound('data.test.p = x', '{"a":{"r":["x","y"]}}'));
});

test('reading one key does not see another branch conflict or error', () => {
  const body = 'p[q].r := i if q := ["a", "b", "b"][i]';
  assert.equal(run(body, 'data.test.p.a.r = x'), bound('data.test.p.a.r = x', '0'));
  assert.throws(() => run(body, 'data.test.p = x'), conflict);
  assert.throws(() => run(body, 'data.test.p[k].r = x'), conflict);
  assert.equal(run(body, 'data.test.p.z = x'), '[]');
  const err = 'p[q].r := 1/0 if q := "b"\np[q].r := 2 if q := "a"';
  assert.equal(run(err, 'data.test.p.a.r = x', { strict: true }), bound('data.test.p.a.r = x', '2'));
});

test('overlapping definitions merge when they agree and conflict when they do not', () => {
  const agree = 'p[q].r := i if q := ["a", "b"][i]\np.a.r := 0';
  assert.equal(run(agree, 'data.test.p.a = x'), bound('data.test.p.a = x', '{"r":0}'));
  const differ = 'p[q].r := i if q := ["a", "b"][i]\np.a.r := 99';
  assert.throws(() => run(differ, 'data.test.p.a.r = x'), conflict);
  const inject = 'p[q].r := {"s": {"t": 1}} if q := "q"\np.q.r.s.u := 42';
  assert.equal(run(inject, 'data.test.p.q.r.s.t = x'), bound('data.test.p.q.r.s.t = x', '1'));
  assert.throws(() => run(inject, 'data.test.p.q.r.s.u = x'), conflict);
  assert.throws(() => run(inject, 'data.test.p = x'), conflict);
});

test('partial-object rules share the node; an entry written after the ref rules merges', () => {
  const beside = 'p[q] := 1 if q := "a"\np[q].r := 2 if q := "b"';
  assert.equal(run(beside, 'data.test.p = x'), bound('data.test.p = x', '{"a":1,"b":{"r":2}}'));
  const after = 'p[q].r := 1 if q := "a"\np[q] := {"r": 1} if q := "a"';
  assert.equal(run(after, 'data.test.p = x'), bound('data.test.p = x', '{"a":{"r":1}}'));
  const before = 'p[q] := {"r": 1} if q := "a"\np[q].r := 1 if q := "a"';
  assert.throws(() => run(before, 'data.test.p = x'), conflict);
});

test('an empty ref document is defined; undefined segments contribute nothing', () => {
  const empty = 'p[q].r := 1 if { q := "a"; false }';
  assert.equal(run(empty, 'data.test.p = x'), bound('data.test.p = x', '{}'));
  const deep = 'p.q[x].r := 1 if { x := "a"; false }';
  assert.equal(run(deep, 'data.test.p = x'), bound('data.test.p = x', '{"q":{}}'));
  assert.equal(run('p[input.x].r := 1', 'data.test.p = x', { input: '{}' }), bound('data.test.p = x', '{}'));
});

test('any value may be a segment key, and a variable query segment ranges over the document', () => {
  const body = 'p[q].r := 1 if q := [[1, 2], {"a": 1}, true, null][_]';
  assert.equal(run(body, 'data.test.p[[1, 2]].r = x'), bound('data.test.p[[1, 2]].r = x', '1'));
  const rows = JSON.parse(run('p[q].r := i if q := ["a", "b"][i]', 'data.test.p[k].r = x'));
  assert.deepEqual(rows.map((r) => r.bindings).sort((a, b) => a.x - b.x), [{ k: 'a', x: 0 }, { k: 'b', x: 1 }]);
});

test('conflicting rule kinds and recursion name the ref head', () => {
  const mixed = 'p[q].r := 1 if q := "a"\np := {}';
  assert.throws(
    () => run(mixed, 'data.test.p = x'),
    (err) => err.code === 'rego_type_error' && err.message === 'conflicting rules data.test.p[q].r found',
  );
  const containsObject = 'p[q] contains "x" if q := "a"\np[q] := 1 if q := "b"';
  assert.throws(
    () => run(containsObject, 'data.test.p = x'),
    (err) => err.code === 'rego_type_error' && err.message === 'conflicting rules data.test.p[q] found',
  );
  const recursive = 'p[q].r := data.test.p.a.r if q := "a"';
  assert.throws(
    () => run(recursive, 'data.test.p = x'),
    (err) => err.code === 'rego_recursion_error'
      && err.message === 'rule data.test.p[q].r is recursive: data.test.p[q].r -> data.test.p[q].r',
  );
});
