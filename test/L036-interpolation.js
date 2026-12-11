// L036-interpolation: template strings. Expected outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (query, extra = {}) => rego({ query, ...extra });
const bindings = (query, extra) => JSON.parse(run(query, extra)).map((row) => row.bindings ?? {});

test('literal text and escapes', () => {
  assert.deepEqual(bindings('x = $""'), [{ x: '' }]);
  assert.deepEqual(bindings('x = $"foo bar"'), [{ x: 'foo bar' }]);
  assert.deepEqual(bindings('x = $"\\t\\n\\""'), [{ x: '\t\n"' }]);
  assert.deepEqual(bindings('x = $"\\{42}"'), [{ x: '{42}' }]);
  assert.deepEqual(bindings('x = $"\\\\{42}"'), [{ x: '\\42' }]);
  assert.deepEqual(bindings('x = $"a}b"'), [{ x: 'a}b' }]);
  assert.deepEqual(bindings('x = $`a\\nb`'), [{ x: 'a\\nb' }]);
  assert.deepEqual(bindings('x = $`\\{42}`'), [{ x: '{42}' }]);
  assert.deepEqual(bindings('x = $`foo\nbar`'), [{ x: 'foo\nbar' }]);
});

test('expression values as text', () => {
  assert.deepEqual(bindings('x = $"{42}, {13.37}, {true}, {"foo"}, {null}"'),
    [{ x: '42, 13.37, true, foo, null' }]);
  assert.deepEqual(bindings('x = $"{[1, "a"]}, {{3, 1}}, {set()}, {{"b": 1, "a": 2}}"'),
    [{ x: '[1, "a"], {1, 3}, set(), {"a": 2, "b": 1}' }]);
  assert.deepEqual(bindings('x = $"{1 + 2 * 3}"'), [{ x: '7' }]);
  assert.deepEqual(bindings('x = $"{input.a} {data.b}"', { input: '{"a":"x"}', data: '{"b":"y"}' }),
    [{ x: 'x y' }]);
});

test('undefined parts', () => {
  assert.deepEqual(bindings('x = $"{input.x}, {data.y}"'), [{ x: '<undefined>, <undefined>' }]);
  assert.deepEqual(bindings('x = $"{1 / 0}"'), [{ x: '<undefined>' }]);
  assert.throws(() => run('x = $"{1 / 0}"', { strict: true }),
    (err) => err.code === 'eval_builtin_error' && err.message === 'div: divide by zero');
  assert.deepEqual(bindings('x = $"{$"{data.a}"}"', { data: '{}' }), [{ x: '<undefined>' }]);
});

test('nested templates and with', () => {
  const modules = ['package test\na := "foo"\np := $"{$"{a}"} {$`{$`{a}`}`}"\n'];
  assert.deepEqual(bindings('data.test.p = x', { modules }), [{ x: 'foo foo' }]);
  const withMod = ['package test\na := input.a\np := x if { x := $"foo {a with input as {"a": 42}}" }\n'];
  assert.deepEqual(bindings('data.test.p = x', { modules: withMod }), [{ x: 'foo 42' }]);
  const withOut = ['package test\na := input.a\nb := input.b\n'
    + 'p := x if { x := $"foo {a} {b}" with input.a as 42 with input.b as "bar" }\n'];
  assert.deepEqual(bindings('data.test.p = x', { modules: withOut }), [{ x: 'foo 42 bar' }]);
});

test('template in a function head', () => {
  const modules = ['package test\np := f("foo bar")\nf($"{x} {input.y}") := 42 if { x = "foo" }\n'];
  assert.deepEqual(bindings('data.test.p = x', { modules, input: '{"y":"bar"}' }), [{ x: 42 }]);
  const mismatch = ['package test\np := f("foo bar")\nf($"{x} {input.y}") := 42 if { x = "baz" }\n'];
  assert.deepEqual(bindings('data.test.p = x', { modules: mismatch, input: '{"y":"bar"}' }), []);
});

test('parse and compile errors', () => {
  const code = (query) => {
    try {
      run(query);
    } catch (err) {
      return err.code;
    }
    return 'no error';
  };
  assert.equal(code('x = $"{}"'), 'rego_parse_error');
  assert.equal(code('x = $"{y = 1}"'), 'rego_parse_error');
  assert.equal(code('x = $"{not true}"'), 'rego_parse_error');
  assert.equal(code('x = $"a\\}b"'), 'rego_parse_error');
  assert.equal(code('x = $"abc'), 'rego_parse_error');
  assert.equal(code('x = $"{input.xs[_]}"'), 'rego_compile_error');
  assert.equal(code('x = $"{_}"'), 'rego_unsafe_var_error');
});

test('internal.template_string', () => {
  assert.deepEqual(bindings('x = internal.template_string(["a", 1, true, [2]])'), [{ x: 'a1true[2]' }]);
});
