// L038-arith: `+ - * / %` and unary minus (DESIGN.md "Leaves"). Expected outcomes are OPA v1.23.0's:
// two integers stay exact at any size; anything else is a 64-bit-precision binary float printed as Go
// prints it (shortest digits that read back, exponent form outside [1e-4, 1e6), an integer value in
// full); rem is integer-only; minus on two sets is difference.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';
import { add, divide, multiply, subtract } from '../src/builtins/arith.js';
import { num } from '../src/core/number.js';

const run = (query, extra = {}) => rego({ query, ...extra });

// The canonical result text binds x to exactly this number text.
function binds(query, text) {
  assert.ok(run(query).includes(`"x":${text}`), `${query} -> ${run(query)}, want x=${text}`);
}

test('integers are exact at any size', () => {
  binds('x := 1 + 2', '3');
  binds('x := 9007199254740993 + 1', '9007199254740994');
  binds('x := 123456789 * 987654321', '121932631112635269');
  binds('x := 1e100 + 1', `1${'0'.repeat(99)}1`);
  binds('x := 5 - 8', '-3');
  binds('x := 100 / 10', '10');
  binds('x := 1e100 / 4', `25${'0'.repeat(98)}`);
});

test('non-integers are 64-bit floats, printed shortest', () => {
  binds('x := 1 / 3', '0.33333333333333333334');
  binds('x := 10 / 3', '3.3333333333333333333');
  binds('x := 355 / 113', '3.1415929203539823009');
  binds('x := 0.1 + 0.2', '0.3');
  binds('x := 0.3 - 0.1', '0.20000000000000000002');
  binds('x := 0.1 * 0.1', '0.010000000000000000001');
  binds('x := 1.5 + 1.5', '3');
  binds('x := 5 / 2', '2.5');
  binds('x := 1 / 8', '0.125');
  binds('x := 1e100 / 3', `33333333333333333333${'0'.repeat(80)}`);
});

test('exponent form outside [1e-4, 1e6), plain inside', () => {
  binds('x := 123456.789 + 0', '123456.789');
  binds('x := 1234567.89 + 0', '1.23456789e+06');
  binds('x := 0.000123456 + 0', '0.000123456');
  binds('x := 0.0000123456 + 0', '1.23456e-05');
  binds('x := 1e-5 + 0', '1e-05');
  binds('x := 1e15 + 0.1', '1.0000000000000001e+15');
  binds('x := 1000000 - 0.5', '999999.5');
});

test('rem is integer-only, sign of the dividend', () => {
  binds('x := 5 % 3', '2');
  binds('x := -5 % 3', '-2');
  binds('x := 5 % -3', '2');
  binds('x := 5 % 2.0', '1');
  binds('x := 1e100 % 3', '1');
  assert.equal(run('x := 5.5 % 2'), '[]');
  assert.equal(run('x := 5 % 0'), '[]');
  assert.throws(() => run('x := 5.5 % 2', { strict: true }),
    (err) => err.code === 'eval_builtin_error' && err.message === 'rem: modulo on floating-point number');
  assert.throws(() => run('x := 5 % 0', { strict: true }),
    (err) => err.code === 'eval_builtin_error' && err.message === 'rem: modulo by zero');
});

test('division by zero, and operand types', () => {
  assert.equal(run('x := 1 / 0'), '[]');
  assert.throws(() => run('x := 1 / 0', { strict: true }),
    (err) => err.code === 'eval_builtin_error' && err.message === 'div: divide by zero');
  const input = '{"s":"a","n":1}';
  assert.throws(() => run('x := input.s + input.n', { input, strict: true }),
    (err) => err.code === 'eval_type_error' && err.message === 'plus: operand 1 must be number but got string');
  assert.throws(() => run('x := input.n + input.s', { input, strict: true }),
    (err) => err.code === 'eval_type_error' && err.message === 'plus: operand 2 must be number but got string');
});

test('minus on sets is difference; mismatched operands are type errors', () => {
  assert.equal(run('x := {1, 2, 3} - {2}'),
    '[{"bindings":{"x":[1,3]},"expressions":[{"text":"x := {1, 2, 3} - {2}","value":true}]}]');
  assert.equal(run('x := {1.0, 2} - {1}'),
    '[{"bindings":{"x":[2]},"expressions":[{"text":"x := {1.0, 2} - {1}","value":true}]}]');
  assert.throws(() => run('x := {1} - 1', { strict: true }),
    (err) => err.code === 'eval_type_error' && err.message === 'minus: operand 2 must be set but got number');
  assert.throws(() => run('x := 1 - {1}', { strict: true }),
    (err) => err.code === 'eval_type_error' && err.message === 'minus: operand 2 must be number but got set');
});

test('unary minus and the exported operations', () => {
  binds('x := -5', '-5');
  assert.equal(run('x := -input.n', { input: '{"n":5}' }).includes('"x":-5'), true);
  assert.equal(add(num('0.1'), num('0.2')).text, '0.3');
  assert.equal(subtract(num('5'), num('8')).text, '-3');
  assert.equal(multiply(num('2.675'), num('100')).text, '267.5');
  assert.equal(divide(num('1'), num('3')).text, '0.33333333333333333334');
  assert.throws(() => divide(num('1'), num('0')),
    (err) => err.code === 'eval_builtin_error' && err.message === 'div: divide by zero');
});
