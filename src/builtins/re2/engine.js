// L073-re2 engine entry: compilePattern(pattern) parses Go's regexp syntax and compiles it to the
// Pike VM program. The compiled form's exec(text, from) finds the leftmost-first match at or after
// the string index `from` (a JavaScript string index, as are the indices it returns), or null.
// A match is {index, end, text, groups}: groups[i] is capture group i+1 as {index, end, text}, or
// null when the group did not participate. groupNames[i] is group i+1's name or null. A pattern Go
// refuses throws RegexParseError with Go's message; re2.js turns it into the RegoError OPA reports.

import { parsePattern } from './parse.js';
import { compileProgram } from './program.js';

export { RegexParseError } from './parse.js';

export function compilePattern(pattern) {
  const { node, groups, names } = parsePattern(pattern);
  const machine = compileProgram(node, groups);
  const groupNames = Array.from({ length: groups }, (_, i) => names[i + 1] ?? null);
  return {
    pattern,
    groupCount: groups,
    groupNames,
    exec(text, from = 0) {
      const cps = [];
      const offsets = [0];
      for (const ch of text) {
        cps.push(ch.codePointAt(0));
        offsets.push(offsets[offsets.length - 1] + ch.length);
      }
      let fromPos = offsets.findIndex((offset) => offset >= from);
      if (fromPos === -1) fromPos = cps.length;
      const caps = machine.search(cps, fromPos);
      if (caps === null) return null;
      const span = (slot) => {
        const start = caps[slot];
        const end = caps[slot + 1];
        if (start < 0 || end < 0) return null;
        return { index: offsets[start], end: offsets[end], text: text.slice(offsets[start], offsets[end]) };
      };
      const whole = span(0);
      return {
        index: whole.index,
        end: whole.end,
        text: whole.text,
        groups: Array.from({ length: groups }, (_, i) => span((i + 1) * 2)),
      };
    },
  };
}
