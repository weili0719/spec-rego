// L038-arith: `+ - * / %` and unary minus (minus(0, x)), exact over arbitrary-precision numbers, set
// difference, and the text of a result. Its row is in DESIGN.md "Leaves".
//
// OPA's arithmetic (topdown/arithmetic.go over math/big): two integer operands stay exact (big.Int);
// anything else is a big.Float of 64 bits of precision, operands read at that precision and the result
// rounded to it, printed as Go prints such a float: an integer value in full, else the shortest decimal
// that reads back to the same float, in exponent form outside [1e-4, 1e6). Division of integers that
// does not come out whole takes the float path. rem is integer-only. minus on two sets is difference.
//
// L005-eval answers these five names inside the evaluator (eval/eval/builtins.js SIMPLE_BUILTINS) as a
// stopgap until this leaf lands; registering the table entries alone would never be reached, so this
// module also retires the five names from SIMPLE_BUILTINS, as L015-compare does for its six.

import { SIMPLE_BUILTINS } from '../eval/eval/builtins.js';
import { decimalOf, isInteger, num, toBigInt } from '../core/number.js';
import { builtinError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { isNumber, isSet, setOf } from '../core/value.js';

const PREC = 64n;

// A binary float of PREC bits: sign * mant * 2^exp, mant in [2^(PREC-1), 2^PREC), or zero (mant 0n).
function bitLen(x) {
  return BigInt(x.toString(2).length);
}

// Round sign * mant * 2^exp (mant > 0, sticky: a positive tail below mant's last bit) to PREC bits,
// nearest, ties to even.
function roundFloat(sign, mant, exp, sticky = false) {
  if (mant === 0n) return { sign: 0, mant: 0n, exp: 0n };
  let m = mant;
  let e = exp;
  const excess = bitLen(m) - PREC;
  if (excess > 0n) {
    const kept = m >> excess;
    const dropped = m - (kept << excess);
    const half = 1n << (excess - 1n);
    m = kept;
    e += excess;
    if (dropped > half || (dropped === half && (sticky || (m & 1n) === 1n))) m += 1n;
  } else if (excess < 0n) {
    m <<= -excess;
    e += excess;
  }
  if (m === 1n << PREC) {
    m >>= 1n;
    e += 1n;
  }
  return { sign, mant: m, exp: e };
}

// The PREC-bit float nearest the positive rational p / q, with the given sign.
function floatOfRational(sign, p, q) {
  if (p === 0n) return { sign: 0, mant: 0n, exp: 0n };
  // Scale so the quotient has PREC+2 bits, then round with the remainder as sticky.
  let shift = PREC + 2n - (bitLen(p) - bitLen(q));
  let numr = p;
  let den = q;
  if (shift >= 0n) numr <<= shift;
  else den <<= -shift;
  let quot = numr / den;
  const rem = numr % den;
  // quot may have PREC+1 or PREC+3 bits; roundFloat normalises, sticky from rem.
  return roundFloat(sign, quot, -shift, rem !== 0n);
}

// A RegoNumber read as a PREC-bit float (OPA reads the operand text into a big.Float).
function floatOf(n) {
  const d = decimalOf(n);
  if (d.sign === 0) return { sign: 0, mant: 0n, exp: 0n };
  const digits = BigInt(d.digits);
  const scale = d.exp - BigInt(d.digits.length); // value = digits * 10^scale
  if (scale >= 0n) return floatOfRational(d.sign, digits * 10n ** scale, 1n);
  return floatOfRational(d.sign, digits, 10n ** -scale);
}

function addFloats(x, y) {
  if (x.sign === 0) return y;
  if (y.sign === 0) return x;
  const e = x.exp < y.exp ? x.exp : y.exp;
  const dx = x.exp - e;
  const dy = y.exp - e;
  if (dx > 200n) return roundFloat(x.sign, x.mant, x.exp, true);
  if (dy > 200n) return roundFloat(y.sign, y.mant, y.exp, true);
  const sum = BigInt(x.sign) * (x.mant << dx) + BigInt(y.sign) * (y.mant << dy);
  if (sum === 0n) return { sign: 0, mant: 0n, exp: 0n };
  return roundFloat(sum < 0n ? -1 : 1, sum < 0n ? -sum : sum, e);
}

function mulFloats(x, y) {
  if (x.sign === 0 || y.sign === 0) return { sign: 0, mant: 0n, exp: 0n };
  return roundFloat(x.sign * y.sign, x.mant * y.mant, x.exp + y.exp);
}

function divFloats(x, y) {
  if (x.sign === 0) return { sign: 0, mant: 0n, exp: 0n };
  const shift = x.exp - y.exp;
  let p = x.mant;
  let q = y.mant;
  if (shift >= 0n) p <<= shift;
  else q <<= -shift;
  return floatOfRational(x.sign * y.sign, p, q);
}

// The exact value of a float as [numerator, denominator] of positive bigints (zero: [0n, 1n]).
function rationalOf(f) {
  if (f.mant === 0n) return [0n, 1n];
  if (f.exp >= 0n) return [f.mant << f.exp, 1n];
  return [f.mant, 1n << -f.exp];
}

function isIntFloat(f) {
  return f.mant === 0n || f.exp >= 0n || f.mant % (1n << -f.exp) === 0n;
}

// Decimal digits of the positive rational p/q rounded to `count` significant digits, nearest, ties to
// even, as {digits, point} with value = 0.digits * 10^point. Also the exact comparison of the rounded
// candidate against p/q is left to the caller through `rest`.
function roundedDigits(p, q, count) {
  // point: 10^(point-1) <= p/q < 10^point
  let point = BigInt(p.toString().length - q.toString().length);
  const cmpPow = (k) => {
    // sign of p/q - 10^k
    if (k >= 0n) {
      const rhs = q * 10n ** k;
      return p < rhs ? -1 : p > rhs ? 1 : 0;
    }
    const lhs = p * 10n ** -k;
    return lhs < q ? -1 : lhs > q ? 1 : 0;
  };
  while (cmpPow(point) >= 0) point += 1n;
  while (cmpPow(point - 1n) < 0) point -= 1n;
  const shift = BigInt(count) - point;
  let numr = p;
  let den = q;
  if (shift >= 0n) numr *= 10n ** shift;
  else den *= 10n ** -shift;
  let quot = numr / den;
  const rem = numr % den;
  const twice = rem * 2n;
  if (twice > den || (twice === den && (quot & 1n) === 1n)) quot += 1n;
  let digits = quot.toString();
  if (digits.length > count) {
    digits = digits.slice(0, count);
    point += 1n;
  }
  return { digits: digits.padStart(count, '0'), point };
}

// Whether the decimal 0.digits * 10^point reads back (rounded to PREC bits) to float f: it must lie
// between the midpoints to f's neighbours, endpoints included exactly when f's mantissa is even.
function readsBack(digits, point, f) {
  const scale = point - BigInt(digits.length);
  let cand;
  if (scale >= 0n) cand = floatOfRational(f.sign, BigInt(digits) * 10n ** scale, 1n);
  else cand = floatOfRational(f.sign, BigInt(digits), 10n ** -scale);
  return cand.mant === f.mant && cand.exp === f.exp;
}

// Shortest decimal digits that read back to f, as {digits, point} with value = 0.digits * 10^point.
function shortestDigits(f) {
  const [p, q] = rationalOf(f);
  for (let count = 1; count <= 25; count++) {
    const { digits, point } = roundedDigits(p, q, count);
    if (readsBack(digits, point, f)) return { digits: digits.replace(/0+$/, '') || '0', point };
  }
  return null;
}

// Go's big.Float Text('g', -1) of a non-integer float: shortest digits that read back to it, exponent
// form when the decimal exponent is below -4 or at least 6.
function floatText(f) {
  const { digits, point } = shortestDigits(f);
  const sciExp = point - 1n;
  let body;
  if (sciExp < -4n || sciExp >= 6n) {
    const mant = digits.length === 1 ? digits : `${digits[0]}.${digits.slice(1)}`;
    const expText = (sciExp < 0n ? -sciExp : sciExp).toString().padStart(2, '0');
    body = `${mant}e${sciExp < 0n ? '-' : '+'}${expText}`;
  } else if (point <= 0n) {
    body = `0.${'0'.repeat(Number(-point))}${digits}`;
  } else if (BigInt(digits.length) <= point) {
    body = digits + '0'.repeat(Number(point) - digits.length);
  } else {
    body = `${digits.slice(0, Number(point))}.${digits.slice(Number(point))}`;
  }
  return f.sign < 0 ? `-${body}` : body;
}

// The RegoNumber of a computed float: an integer value as its shortest digits padded with zeros in
// full (OPA prints the big.Float, not the exact binary integer), else floatText.
function numberOfFloat(f) {
  if (f.mant === 0n) return num('0');
  if (isIntFloat(f)) {
    const { digits, point } = shortestDigits(f);
    const body = digits + '0'.repeat(Math.max(0, Number(point) - digits.length));
    return num(f.sign < 0 ? `-${body}` : body);
  }
  return num(floatText(f));
}

function bothIntegers(a, b) {
  const x = toBigInt(a);
  const y = toBigInt(b);
  return x === null || y === null ? null : [x, y];
}

/** add(a, b): the RegoNumber a + b. */
export function add(a, b) {
  const ints = bothIntegers(a, b);
  if (ints !== null) return num(ints[0] + ints[1]);
  return numberOfFloat(addFloats(floatOf(a), floatOf(b)));
}

/** subtract(a, b): the RegoNumber a - b. */
export function subtract(a, b) {
  const ints = bothIntegers(a, b);
  if (ints !== null) return num(ints[0] - ints[1]);
  const y = floatOf(b);
  return numberOfFloat(addFloats(floatOf(a), { sign: -y.sign, mant: y.mant, exp: y.exp }));
}

/** multiply(a, b): the RegoNumber a * b. */
export function multiply(a, b) {
  const ints = bothIntegers(a, b);
  if (ints !== null) return num(ints[0] * ints[1]);
  return numberOfFloat(mulFloats(floatOf(a), floatOf(b)));
}

/** divide(a, b): the RegoNumber a / b; throws div's errors. */
export function divide(a, b) {
  if (decimalOf(b).sign === 0) throw builtinError('div', 'divide by zero');
  const ints = bothIntegers(a, b);
  if (ints !== null && ints[0] % ints[1] === 0n) return num(ints[0] / ints[1]);
  return numberOfFloat(divFloats(floatOf(a), floatOf(b)));
}

function remainder(a, b) {
  if (!isInteger(a) || !isInteger(b)) throw builtinError('rem', 'modulo on floating-point number');
  if (decimalOf(b).sign === 0) throw builtinError('rem', 'modulo by zero');
  const ints = bothIntegers(a, b);
  if (ints !== null) return num(ints[0] % ints[1]);
  // Integers past toBigInt's digit cap: the float path's remainder is not OPA's; keep exact by
  // reducing the decimal digits directly.
  const x = decimalOf(a);
  const y = decimalOf(b);
  const xi = BigInt(x.digits) * 10n ** (x.exp - BigInt(x.digits.length));
  const yi = BigInt(y.digits) * 10n ** (y.exp - BigInt(y.digits.length));
  return num(BigInt(x.sign) * (xi % yi));
}

function numbers(name, a, b) {
  operandOf(name, 1, a, 'number');
  operandOf(name, 2, b, 'number');
  return [a, b];
}

const NAMES = ['plus', 'minus', 'mul', 'div', 'rem'];
for (const name of NAMES) SIMPLE_BUILTINS.delete(name);

defineBuiltin('plus', { fn: ([a, b]) => add(...numbers('plus', a, b)) });
defineBuiltin('mul', { fn: ([a, b]) => multiply(...numbers('mul', a, b)) });
defineBuiltin('div', { fn: ([a, b]) => divide(...numbers('div', a, b)) });
defineBuiltin('rem', { fn: ([a, b]) => remainder(...numbers('rem', a, b)) });
defineBuiltin('minus', {
  fn: ([a, b]) => {
    operandOf('minus', 1, a, 'number', 'set');
    if (isSet(a)) {
      operandOf('minus', 2, b, 'set');
      return setOf([...a.values()].filter((v) => !b.has(v)));
    }
    operandOf('minus', 2, b, 'number');
    return subtract(a, b);
  },
});
