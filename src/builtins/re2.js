// L073-re2: The RE2 engine, Go's regexp syntax and leftmost-first matching, regex.match,
// regex.is_valid. Its row is in DESIGN.md "Leaves".
//
// OPA's regex builtins (v1/topdown/regex.go) compile the pattern with Go's regexp (RE2): syntax.Perl
// for regex.is_valid, regexp.Compile for regex.match. regex.match(pattern, string) is whether the
// pattern matches anywhere in the string; a pattern Go refuses is the builtin error
// `regex.match: error parsing regexp: ...`, Go's parse message letter for letter. regex.is_valid
// answers false for a pattern Go refuses (and, in OPA's builtin, for a non-string operand too).
// The engine itself is in re2/: parser, character classes, and the Pike VM that gives leftmost-first
// matching with captures in linear time. compileRegex is the shared export the regex leaves below
// this one build on: {exec(text, from)} as re2/engine.js describes, or a RegoError of Go's message.

import { CODES, regoError } from '../core/errors.js';
import { builtinError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { RegexParseError, compilePattern } from './re2/engine.js';

/** The compiled RE2 program of `pattern` ({exec(text, from)}), or a RegoError of Go's parse message. */
export function compileRegex(pattern) {
  try {
    return compilePattern(pattern);
  } catch (error) {
    if (error instanceof RegexParseError) throw regoError(CODES.evalBuiltin, error.message);
    throw error;
  }
}

defineBuiltin('regex.match', {
  fn: ([pattern, text]) => {
    operandOf('regex.match', 1, pattern, 'string');
    operandOf('regex.match', 2, text, 'string');
    let compiled;
    try {
      compiled = compilePattern(pattern);
    } catch (error) {
      if (error instanceof RegexParseError) throw builtinError('regex.match', error.message);
      throw error;
    }
    return compiled.exec(text) !== null;
  },
});

defineBuiltin('regex.is_valid', {
  fn: ([pattern]) => {
    if (typeof pattern !== 'string') return false;
    try {
      compilePattern(pattern);
      return true;
    } catch (error) {
      if (error instanceof RegexParseError) return false;
      throw error;
    }
  },
});
