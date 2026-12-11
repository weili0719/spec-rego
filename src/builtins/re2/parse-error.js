// L073-re2: Go's regexp parse error, word for word:
// `error parsing regexp: <message>: \`<expression>\``.

export class RegexParseError extends Error {}

export function fail(message, expr) {
  throw new RegexParseError(`error parsing regexp: ${message}: \`${expr}\``);
}
