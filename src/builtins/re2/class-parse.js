// L073-re2 character classes: [...] as a predicate on a code point. Go has no nested classes or
// && intersection: [ and & inside a class are literals, and a ] first (after an optional ^) is a
// literal too. Ranges fold with the i flag before negation applies.

import { POSIX_CLASSES, rangesPredicate } from './classes.js';
import { fail } from './parse-error.js';

// A [...] class as a predicate. Go has no nested classes or && intersection: [ and & are literals.
export function parseClass(p, flags) {
  const start = p.pos;
  p.pos += 1; // [
  let negated = false;
  if (p.peek() === '^') { negated = true; p.pos += 1; }
  const predicate = classItems(p, flags, start, true);
  if (p.eof() || p.peek() !== ']') fail('missing closing ]', p.s.slice(start));
  p.pos += 1;
  return negated ? (cp) => !predicate(cp) : predicate;
}

// The union of a class's items, stopping at the closing ].
function classItems(p, flags, start, first) {
  const predicates = [];
  let isFirst = first;
  for (;;) {
    if (p.eof()) fail('missing closing ]', p.s.slice(start));
    if (p.peek() === ']' && !isFirst) break;
    predicates.push(classItem(p, flags, start, isFirst));
    isFirst = false;
  }
  return (cp) => predicates.some((pred) => pred(cp));
}

function classItem(p, flags, start, isFirst) {
  if (p.startsWith('[:')) {
    const posix = posixItem(p, );
    if (posix !== null) return posix;
  }
  const itemStart = p.pos;
  const single = classChar(p, flags, start, isFirst);
  if (single.pred !== undefined) {
    // A class item may still be a range's low end only as [\d-z]: '-' and the char join the union.
    return single.pred;
  }
  if (p.peek() === '-' && p.peekAt(1) !== ']' && p.peekAt(1) !== undefined
) {
    p.pos += 1;
    const high = classChar(p, flags, start, false);
    if (high.pred !== undefined) fail('invalid escape sequence', high.text);
    if (single.cp > high.cp) fail('invalid character class range', p.s.slice(itemStart, p.pos));
    return rangesPredicate([[single.cp, high.cp]], flags.i);
  }
  return rangesPredicate([[single.cp, single.cp]], flags.i);
}

// One class element: {cp} or {pred, text} for a class escape.
function classChar(p, flags, start, isFirst) {
  if (p.peek() === '\\') {
    const escapeStart = p.pos;
    p.pos += 1;
    if (p.eof()) fail('missing closing ]', p.s.slice(start));
    if (p.peek() === 'Q') { // \Q...\E inside a class: the quoted run, as a union
      const quoted = p.parseQuoted(flags);
      const parts = quoted.t === 'cat' ? quoted.parts : [quoted];
      return { pred: (cp) => parts.some((part) => part.t === 'char' && part.pred(cp)), text: '\\Q' };
    }
    const item = p.escapeItem(flags, escapeStart, true);
    if (item.pred !== undefined) return { pred: item.pred, text: p.s.slice(escapeStart, p.pos) };
    return item;
  }
  if (p.peek() === ']' && !isFirst) fail('missing closing ]', p.s.slice(start));
  return { cp: p.nextCodePoint() };
}

function posixItem(p) {
  const match = /^\[:(\^?)([a-z]+):\]/.exec(p.s.slice(p.pos, p.pos + 16));
  if (match === null) return null;
  const ranges = POSIX_CLASSES[match[2]];
  if (ranges === undefined) fail('invalid character class range', match[0]);
  p.pos += match[0].length;
  const base = rangesPredicate(ranges, false);
  return match[1] === '^' ? (cp) => !base(cp) : base;
}
