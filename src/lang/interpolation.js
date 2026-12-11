// L036-interpolation: Template strings `$"…{expr}…"` and `` $`…` ``: values as text, escapes, undefined parts.
// Its row is in DESIGN.md "Leaves".
//
// The lexeme scans a whole template into one `template` token whose value holds the literal parts (decoded) and
// the source of each `{expr}`; the term parser reads each expression source as a one-literal query, so a nested
// template, a comprehension or a `with` inside an expression parses by the ordinary rules. A part whose value is
// undefined writes `<undefined>`; a string part writes itself, any other value its Rego text (core/text.js).

import { children } from '../core/ast-walk.js';
import { CODES, RegoError, regoError } from '../core/errors.js';
import { first } from '../core/eval.js';
import { defineBuiltin, defineLexeme, defineMatch, defineNode, defineSyntax } from '../core/registry.js';
import { textOf } from '../core/text.js';
import { equal, isObject, objectOf } from '../core/value.js';
import { parseQuery } from '../parser/parser.js';

const ESCAPES = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const HEX4 = /^[0-9a-fA-F]{4}$/;
const WILDCARD = /^_\$\d+$/;
const COMPREHENSIONS = new Set(['ArrayCompr', 'SetCompr', 'ObjectCompr', 'Every']);

const fail = (message) => {
  throw regoError(CODES.parse, message);
};

// The decoded escape after a backslash in a $"…" literal, the backslash already consumed.
function readEscape(s) {
  if (s.eof()) fail('non-terminated string');
  const ch = s.advance();
  if (ESCAPES[ch] !== undefined) return ESCAPES[ch];
  if (ch !== 'u') fail('illegal escape sequence');
  const hex = s.source.slice(s.pos, s.pos + 4);
  if (!HEX4.test(hex)) fail('illegal escape sequence');
  for (let i = 0; i < 4; i += 1) s.advance();
  return String.fromCharCode(parseInt(hex, 16));
}

// Past a plain string or raw string starting at the scanner, for brace counting inside an expression.
function skipString(s) {
  const quote = s.advance();
  while (!s.eof()) {
    const ch = s.advance();
    if (ch === quote) return;
    if (quote === '"' && ch === '\\' && !s.eof()) s.advance();
    if (quote === '"' && ch === '\n') fail('non-terminated string');
  }
  fail('non-terminated string');
}

// The source inside a `{…}` template expression, the opening brace at the scanner and the closing one consumed.
// Braces nest; strings, raw strings, nested templates and comments hold no brace that counts.
function scanExpression(s) {
  s.advance();
  const start = s.pos;
  let depth = 1;
  while (!s.eof()) {
    const ch = s.peek();
    if (ch === '"' || ch === '`') skipString(s);
    else if (ch === '$' && (s.peek(1) === '"' || s.peek(1) === '`')) scanTemplate(s, false);
    else if (ch === '#') {
      while (!s.eof() && s.peek() !== '\n' && s.peek() !== '\r') s.advance();
    } else if (ch === '{') {
      depth += 1;
      s.advance();
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const source = s.source.slice(start, s.pos);
        s.advance();
        return source;
      }
      s.advance();
    } else s.advance();
  }
  return fail('non-terminated string');
}

// A template at the scanner (`$` then a quote). With `collect`, its parts: decoded literal strings and
// `{expr}` records holding each expression's source. Without, the template is only scanned past.
function scanTemplate(s, collect) {
  s.advance();
  const quote = s.advance();
  const multiline = quote === '`';
  const parts = [];
  let literal = '';
  const flush = () => {
    if (collect && literal !== '') parts.push(literal);
    literal = '';
  };
  for (;;) {
    if (s.eof()) fail('non-terminated string');
    const ch = s.peek();
    if (ch === quote) {
      s.advance();
      flush();
      return { multiline, parts };
    }
    if (ch === '{') {
      flush();
      const expr = scanExpression(s);
      if (collect) parts.push({ expr });
    } else if (ch === '\\' && s.peek(1) === '{') {
      s.advance();
      s.advance();
      literal += '{';
    } else if (multiline) {
      literal += s.advance();
    } else if (ch === '\n') {
      fail('non-terminated string');
    } else if (ch === '\\') {
      s.advance();
      literal += readEscape(s);
    } else {
      if (ch.charCodeAt(0) < 0x20 && ch !== '\r' && ch !== '\t') fail('invalid control character in string');
      literal += s.advance();
    }
  }
}

function lexTemplate(s, nl) {
  const { pos: start, line, col } = s;
  const value = scanTemplate(s, true);
  value.parts = value.parts.map((part) => (typeof part === 'string' ? part.toWellFormed() : part));
  return { type: 'template', value, text: s.source.slice(start, s.pos), start, end: s.pos, line, col, nl };
}

let wildcardCount = 0;

// A wildcard outside a comprehension or `every` body is OPA's undeclared `_` in a template expression; one
// inside is renamed apart, as each expression source is parsed with its own wildcard counter.
function checkWildcards(node, inside) {
  if (node.kind === 'Var' && WILDCARD.test(node.name)) {
    if (!inside) throw regoError(CODES.compile, 'var _ is undeclared');
    node.name = `_$tpl${wildcardCount}`;
    wildcardCount += 1;
    return;
  }
  const nested = inside || COMPREHENSIONS.has(node.kind);
  for (const child of children(node)) checkWildcards(child, nested);
}

// One `{expr}` part: the term of its one literal, carrying any `with` modifiers the literal had.
function parsePart(source) {
  if (source.trim() === '') fail('empty template-string expression');
  const body = parseQuery(source);
  if (body.length !== 1) fail('expected } to end template string expression');
  const [literal] = body;
  if (literal.negated || literal.kind !== 'Expr') fail('unexpected literal in template-string expression');
  const term = literal.term;
  const fn = term.kind === 'Call' ? term.fn?.head?.name : undefined;
  if (fn === 'eq' || fn === 'assign') fail('unexpected unification in template-string expression');
  // A lone `_` part is OPA's unsafe variable; a nested one is undeclared (checkWildcards).
  if (term.kind === 'Var' && WILDCARD.test(term.name)) term.name = '_';
  else checkWildcards(term, false);
  for (const mod of literal.with) checkWildcards(mod.value, false);
  // A part with modifiers rides in a nested Template node, whose shape the compiler's rewrites preserve.
  if (literal.with.length === 0) return term;
  return { kind: 'Template', text: source, parts: [term], multiline: false, with: literal.with };
}

function parseTemplate(p, tok) {
  const parts = tok.value.parts.map((part) => (typeof part === 'string' ? part : parsePart(part.expr)));
  return { kind: 'Template', text: tok.text, parts, multiline: tok.value.multiline };
}

// The text a part value writes: a string itself, any other value its Rego text, undefined `<undefined>`.
const partText = (value) => (value === undefined ? '<undefined>' : typeof value === 'string' ? value : textOf(value));

// `doc` with `path` replaced by `value`, for a part's `with` modifiers.
function setAtPath(doc, path, value) {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  const pairs = isObject(doc) ? doc.entries().filter(([k]) => !equal(k, head)) : [];
  pairs.push([head, setAtPath(isObject(doc) ? doc.get(head) : undefined, rest, value)]);
  return objectOf(pairs);
}

// The [value, env] of an expression part, its `with` modifiers applied in order, or undefined. A builtin
// error in a part makes the part undefined (strict mode rethrows), as OPA's template_string call does.
function partValue(part, env) {
  try {
    return partValueInner(part, env);
  } catch (err) {
    if (err instanceof RegoError && (err.code === CODES.evalType || err.code === CODES.evalBuiltin)) {
      env.ctx.builtinErrors.push(err);
      if (env.ctx.strict) throw err;
      return undefined;
    }
    throw err;
  }
}

function partValueInner(part, env) {
  if (part.with === undefined) return first(part, env);
  let ctx = env.ctx;
  let current = env;
  for (const mod of part.with) {
    const found = first(mod.value, current);
    if (found === undefined) return undefined;
    current = found[1];
    const path = mod.target.path.map((seg) => (seg.kind === 'Scalar' ? seg.value : undefined));
    if (path.includes(undefined)) return undefined;
    if (mod.target.head.name === 'input') ctx = ctx.derive({ input: setAtPath(ctx.input, path, found[0]) });
    else if (mod.target.head.name === 'data') ctx = ctx.derive({ data: setAtPath(ctx.data, path, found[0]) });
    else return undefined;
  }
  const term = { ...part };
  delete term.with;
  const found = first(term, current.withContext(ctx));
  return found === undefined ? undefined : [found[0], found[1].withContext(env.ctx)];
}

function* evalTemplate(node, env) {
  let out = '';
  let current = env;
  for (const part of node.parts) {
    if (typeof part === 'string') {
      out += part;
    } else {
      const found = partValue(part, current);
      out += partText(found?.[0]);
      if (found !== undefined) current = found[1];
    }
  }
  yield [out, current];
}

// Matching a template against a known string, as in a function head: literal parts must stand where they are
// written; an unbound variable part takes each substring that lets the rest match, any other part the text its
// value writes. The body then decides among the bindings this yields.
function* matchTemplate(node, value, env) {
  if (typeof value !== 'string') return;
  yield* matchParts(node.parts, 0, value, 0, env);
}

function* matchParts(parts, index, value, pos, env) {
  if (index === parts.length) {
    if (pos === value.length) yield env;
    return;
  }
  const part = parts[index];
  if (typeof part === 'string') {
    if (value.startsWith(part, pos)) yield* matchParts(parts, index + 1, value, pos + part.length, env);
    return;
  }
  if (part.kind === 'Var' && part.with === undefined && !env.isBound(part.name)) {
    for (let end = pos; end <= value.length; end += 1) {
      yield* matchParts(parts, index + 1, value, end, env.bind(part.name, value.slice(pos, end)));
    }
    return;
  }
  for (const [partVal, e] of partValues(part, env)) {
    const text = partText(partVal);
    if (value.startsWith(text, pos)) yield* matchParts(parts, index + 1, value, pos + text.length, e);
  }
}

// Every [value, env] an expression part takes, or one undefined when it takes none.
function* partValues(part, env) {
  const found = partValue(part, env);
  if (found === undefined) yield [undefined, env];
  else yield found;
}

defineLexeme('$', lexTemplate);
defineSyntax('term', 'template', parseTemplate);
defineNode('Template', evalTemplate);
defineMatch('Template', matchTemplate);
defineBuiltin('internal.template_string', {
  fn: ([parts]) => (Array.isArray(parts) ? parts.map(partText).join('') : ''),
});
