// L073-re2 parser: Go's regexp syntax (RE2, syntax.Perl) to an AST for program.js. Errors are Go's
// parse errors, word for word: `error parsing regexp: <message>: \`<expression>\``. Flags i, m, s, U
// and x are parse-time state, scoped by groups as Go scopes them. No backreferences, no lookaround:
// those are Go's parse errors, not features.

import {
  PERL_CLASSES, inRanges, literalPredicate, rangesPredicate, unicodePredicate,
} from './classes.js';
import { parseClass } from './class-parse.js';

import { fail } from './parse-error.js';

export { RegexParseError } from './parse-error.js';

const ESCAPED_CHARS = { a: 7, f: 12, t: 9, n: 10, r: 13, v: 11 };
const FLAG_CHARS = 'imsU';

class Parser {
  constructor(pattern) {
    this.s = pattern;
    this.pos = 0;
    this.groups = 0;
    this.names = [];
    this.depth = 0;
  }

  eof() { return this.pos >= this.s.length; }
  peek() { return this.s[this.pos]; }
  peekAt(n) { return this.s[this.pos + n]; }
  startsWith(text) { return this.s.startsWith(text, this.pos); }

  nextCodePoint() {
    const cp = this.s.codePointAt(this.pos);
    this.pos += cp > 0xffff ? 2 : 1;
    return cp;
  }

  skipFreeSpace(flags) {
    if (!flags.x) return;
    for (;;) {
      while (!this.eof() && ' \t\n\r\f'.includes(this.peek())) this.pos += 1;
      if (this.peek() !== '#') return;
      while (!this.eof() && this.peek() !== '\n') this.pos += 1;
    }
  }

  parse() {
    const node = this.parseAlternation({ i: false, m: false, s: false, U: false, x: false });
    if (!this.eof()) fail('unexpected )', this.s);
    return { node, groups: this.groups, names: this.names };
  }

  parseAlternation(flags) {
    const parts = [this.parseConcat(flags)];
    while (this.peek() === '|') {
      this.pos += 1;
      parts.push(this.parseConcat(flags));
    }
    return parts.length === 1 ? parts[0] : { t: 'alt', parts };
  }

  parseConcat(flags) {
    const parts = [];
    for (;;) {
      this.skipFreeSpace(flags);
      if (this.eof() || this.peek() === '|' || this.peek() === ')') break;
      const atom = this.parseAtom(flags);
      if (atom === null) continue; // a flag setting (?i): no node, flags already updated in place
      this.skipFreeSpace(flags);
      parts.push(this.parseRepetition(atom, flags));
    }
    if (parts.length === 0) return { t: 'empty' };
    return parts.length === 1 ? parts[0] : { t: 'cat', parts };
  }

  // A repetition suffix if one follows; also the missing-argument and nested-repetition errors.
  repeatAt() {
    const ch = this.peek();
    if (ch === '*' || ch === '+' || ch === '?') {
      return { text: ch, min: ch === '+' ? 1 : 0, max: ch === '?' ? 1 : Infinity, length: 1 };
    }
    if (ch !== '{') return null;
    const match = /^\{(\d+)(,(\d*))?\}/.exec(this.s.slice(this.pos, this.pos + 24));
    if (match === null) return null;
    const min = Number(match[1]);
    const max = match[2] === undefined ? min : (match[3] === '' ? Infinity : Number(match[3]));
    if (min > 1000 || (max !== Infinity && max > 1000) || min > max) fail('invalid repeat count', match[0]);
    return { text: match[0], min, max, length: match[0].length };
  }

  parseRepetition(atom, flags) {
    const repeat = this.repeatAt();
    if (repeat === null) return atom;
    this.pos += repeat.length;
    let greedy = !flags.U;
    if (this.peek() === '?') { this.pos += 1; greedy = !greedy; }
    const nested = this.repeatAt();
    if (nested !== null) fail('invalid nested repetition operator', repeat.text + nested.text);
    if (repeat.min === 1 && repeat.max === 1) return atom;
    return { t: 'rep', node: atom, min: repeat.min, max: repeat.max, greedy };
  }

  parseAtom(flags) {
    const ch = this.peek();
    if (ch === '*' || ch === '+' || ch === '?' || (ch === '{' && this.repeatAt() !== null)) {
      fail('missing argument to repetition operator', this.repeatAt().text);
    }
    if (ch === '(') return this.parseGroup(flags);
    if (ch === '[') return { t: 'char', pred: parseClass(this, flags) };
    if (ch === '.') {
      this.pos += 1;
      return { t: 'any', newline: flags.s };
    }
    if (ch === '^' || ch === '$') {
      this.pos += 1;
      const kind = ch === '^' ? (flags.m ? 'bol' : 'bot') : (flags.m ? 'eol' : 'eot');
      return { t: 'assert', kind };
    }
    if (ch === '\\') return this.parseEscape(flags, false);
    const cp = this.nextCodePoint();
    return { t: 'char', pred: literalPredicate(cp, flags.i) };
  }

  parseGroup(flags) {
    const start = this.pos;
    this.pos += 1;
    this.depth += 1;
    if (this.depth > 500) fail('expression nests too deeply', this.s.slice(start, start + 1));
    let capture = true;
    let name = null;
    let scoped = { ...flags };
    if (this.peek() === '?') {
      const kind = this.parseGroupPrefix(start, flags);
      if (kind === null) { this.depth -= 1; return null; } // (?flags): flags set on the caller's object
      capture = kind.capture;
      name = kind.name;
      scoped = kind.flags;
    }
    const index = capture ? ++this.groups : 0;
    if (capture) this.names[index] = name;
    const inner = this.parseAlternation(scoped);
    if (this.eof() || this.peek() !== ')') fail('missing closing )', this.s.slice(start));
    this.pos += 1;
    this.depth -= 1;
    return capture ? { t: 'cap', index, node: inner } : inner;
  }

  // After '(?': returns {capture, name, flags}, or null for a bare (?flags) setting (applied to flags).
  parseGroupPrefix(start, flags) {
    const rest = this.s.slice(this.pos);
    if (rest.startsWith('?:')) { this.pos += 2; return { capture: false, name: null, flags: { ...flags } }; }
    if (rest.startsWith('?P<') || rest.startsWith('?<')) return this.parseNamedGroup(start, flags);
    const flagMatch = /^\?([A-Za-z]*)(?:-([A-Za-z]*))?([:)])/.exec(rest);
    if (flagMatch !== null && [...flagMatch[1], ...(flagMatch[2] ?? '')].every((c) => FLAG_CHARS.includes(c))
      && (flagMatch[1] !== '' || flagMatch[2])) {
      this.pos += flagMatch[0].length;
      const scoped = { ...flags };
      for (const c of flagMatch[1]) scoped[c] = true;
      for (const c of flagMatch[2] ?? '') scoped[c] = false;
      if (flagMatch[3] === ')') { Object.assign(flags, scoped); return null; }
      return { capture: false, name: null, flags: scoped };
    }
    fail('invalid or unsupported Perl syntax', this.s.slice(start, start + 3));
    return null;
  }

  parseNamedGroup(start, flags) {
    const prefixLength = this.startsWith('?P<') ? 3 : 2;
    const nameStart = this.pos + prefixLength;
    const close = this.s.indexOf('>', nameStart);
    if (close === -1) fail('invalid named capture', this.s.slice(start));
    const name = this.s.slice(nameStart, close);
    if (!/^[\p{L}\p{N}_]+$/u.test(name)) {
      fail('invalid named capture', this.s.slice(start, close + 1));
    }
    this.pos = close + 1;
    return { capture: true, name, flags: { ...flags } };
  }

  // An escape outside a class: an assertion, a class, a literal, or a \Q...\E run of literals.
  parseEscape(flags, inClass) {
    const start = this.pos;
    this.pos += 1;
    if (this.eof()) fail('trailing backslash at end of expression', '');
    const ch = this.peek();
    if (!inClass && 'AbBz'.includes(ch)) {
      this.pos += 1;
      const kind = { A: 'bot', z: 'eot', b: 'wordB', B: 'notWordB' }[ch];
      return { t: 'assert', kind };
    }
    if (ch === 'Q' && !inClass) return this.parseQuoted(flags);
    const item = this.escapeItem(flags, start, inClass);
    if (item.pred !== undefined) return { t: 'char', pred: item.pred };
    return { t: 'char', pred: literalPredicate(item.cp, flags.i) };
  }

  parseQuoted(flags) {
    this.pos += 1; // Q
    const parts = [];
    while (!this.eof() && !this.startsWith('\\E')) {
      const cp = this.nextCodePoint();
      parts.push({ t: 'char', pred: literalPredicate(cp, flags.i) });
    }
    if (this.startsWith('\\E')) this.pos += 2;
    if (parts.length === 0) return { t: 'empty' };
    return parts.length === 1 ? parts[0] : { t: 'cat', parts };
  }

  // One escape after the backslash: {cp} for a single code point, {pred} for a class.
  escapeItem(flags, start, inClass) {
    const ch = this.peek();
    if ('dsw'.includes(ch)) {
      this.pos += 1;
      return { pred: rangesPredicate(PERL_CLASSES[ch], false) };
    }
    if ('DSW'.includes(ch)) {
      this.pos += 1;
      const ranges = PERL_CLASSES[ch.toLowerCase()];
      return { pred: (cp) => !inRanges(ranges, cp) };
    }
    if (ch === 'p' || ch === 'P') return this.unicodeItem(start, ch === 'P');
    if (ch in ESCAPED_CHARS) { this.pos += 1; return { cp: ESCAPED_CHARS[ch] }; }
    if (ch === 'x') return { cp: this.hexEscape(start) };
    if (ch >= '0' && ch <= '9') return { cp: this.octalEscape(start) };
    if (/[\p{L}\p{N}]/u.test(ch) || inClass && 'AbBzQ'.includes(ch)) {
      fail('invalid escape sequence', this.s.slice(start, start + 2));
    }
    this.pos += 1;
    return { cp: ch.codePointAt(0) };
  }

  hexEscape(start) {
    this.pos += 1; // x
    if (this.peek() === '{') {
      const close = this.s.indexOf('}', this.pos);
      const digits = close === -1 ? '' : this.s.slice(this.pos + 1, close);
      const value = /^[0-9A-Fa-f]+$/.test(digits) ? Number.parseInt(digits, 16) : NaN;
      if (close === -1 || !(value <= 0x10ffff)) {
        fail('invalid escape sequence', this.s.slice(start, close === -1 ? undefined : close));
      }
      this.pos = close + 1;
      return value;
    }
    const digits = this.s.slice(this.pos, this.pos + 2);
    if (!/^[0-9A-Fa-f]{2}$/.test(digits)) fail('invalid escape sequence', this.s.slice(start, start + 4));
    this.pos += 2;
    return Number.parseInt(digits, 16);
  }

  // Go's octal escape: \0, or two or three octal digits (\77, \101, \777); a lone \1-\9 is invalid.
  octalEscape(start) {
    const first = this.peek();
    const second = this.peekAt(1);
    if (first !== '0' && !(second >= '0' && second <= '7')) {
      fail('invalid escape sequence', this.s.slice(start, start + 2));
    }
    let digits = '';
    while (digits.length < 3 && this.peek() >= '0' && this.peek() <= '7') {
      digits += this.peek();
      this.pos += 1;
    }
    return Number.parseInt(digits, 8);
  }

  unicodeItem(start, negated) {
    this.pos += 1; // p or P
    let name;
    if (this.peek() === '{') {
      const close = this.s.indexOf('}', this.pos);
      if (close === -1) fail('invalid character class range', this.s.slice(start));
      name = this.s.slice(this.pos + 1, close);
      this.pos = close + 1;
    } else if (!this.eof()) {
      name = this.peek();
      this.pos += 1;
    } else {
      fail('invalid character class range', this.s.slice(start));
    }
    let innerNegated = false;
    if (name.startsWith('^')) { innerNegated = true; name = name.slice(1); }
    const base = unicodePredicate(name);
    if (base === null) fail('invalid character class range', this.s.slice(start, this.pos));
    const flip = negated !== innerNegated;
    return { pred: flip ? (cp) => !base(cp) : base };
  }


}

export function parsePattern(pattern) {
  return new Parser(pattern).parse();
}
