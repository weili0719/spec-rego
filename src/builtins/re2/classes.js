// L073-re2 helpers: character classes of Go's regexp syntax (RE2). A class is a predicate on a code
// point. Perl classes (\d \s \w) and POSIX classes ([:alpha:]) are ASCII, as Go defines them; Unicode
// groups (\p{...}) follow Go's tables, approximated by the host's Unicode data for the single code
// point asked about (DESIGN.md: a case's text keeps to characters both agree on). Case folding is Go's
// simple fold: one code point to one code point, with its special orbits (K/k/KELVIN, S/s/long s,
// sigma, the titlecase digraphs, micro/mu, angstrom, ohm).

const range = (lo, hi) => [lo, hi];

export const PERL_CLASSES = {
  d: [range(0x30, 0x39)],
  s: [range(0x09, 0x0a), range(0x0c, 0x0d), range(0x20, 0x20)],
  w: [range(0x30, 0x39), range(0x41, 0x5a), range(0x5f, 0x5f), range(0x61, 0x7a)],
};

export const POSIX_CLASSES = {
  alnum: [range(0x30, 0x39), range(0x41, 0x5a), range(0x61, 0x7a)],
  alpha: [range(0x41, 0x5a), range(0x61, 0x7a)],
  ascii: [range(0x00, 0x7f)],
  blank: [range(0x09, 0x09), range(0x20, 0x20)],
  cntrl: [range(0x00, 0x1f), range(0x7f, 0x7f)],
  digit: [range(0x30, 0x39)],
  graph: [range(0x21, 0x7e)],
  lower: [range(0x61, 0x7a)],
  print: [range(0x20, 0x7e)],
  punct: [range(0x21, 0x2f), range(0x3a, 0x40), range(0x5b, 0x60), range(0x7b, 0x7e)],
  space: [range(0x09, 0x0d), range(0x20, 0x20)],
  upper: [range(0x41, 0x5a)],
  word: PERL_CLASSES.w,
  xdigit: [range(0x30, 0x39), range(0x41, 0x46), range(0x61, 0x66)],
};

export const inRanges = (ranges, cp) => ranges.some(([lo, hi]) => cp >= lo && cp <= hi);

const FOLD_ORBITS = [
  [0x4b, 0x6b, 0x212a], [0x53, 0x73, 0x17f], [0x3a3, 0x3c3, 0x3c2],
  [0x1c4, 0x1c5, 0x1c6], [0x1c7, 0x1c8, 0x1c9], [0x1ca, 0x1cb, 0x1cc], [0x1f1, 0x1f2, 0x1f3],
  [0xb5, 0x39c, 0x3bc], [0xc5, 0xe5, 0x212b], [0x3a9, 0x3c9, 0x2126],
];
const orbitOf = new Map();
for (const orbit of FOLD_ORBITS) for (const cp of orbit) orbitOf.set(cp, orbit);

/** The simple-fold orbit of a code point: itself and every code point Go folds it with. */
export function foldOrbit(cp) {
  const orbit = orbitOf.get(cp);
  if (orbit !== undefined) return orbit;
  const ch = String.fromCodePoint(cp);
  const out = new Set([cp]);
  for (const mapped of [ch.toLowerCase(), ch.toUpperCase()]) {
    const points = [...mapped];
    if (points.length === 1) out.add(points[0].codePointAt(0));
  }
  for (const other of [...out]) {
    const back = String.fromCodePoint(other);
    for (const mapped of [back.toLowerCase(), back.toUpperCase()]) {
      const points = [...mapped];
      if (points.length === 1) out.add(points[0].codePointAt(0));
    }
  }
  return [...out];
}

/** A predicate matching one literal code point, fold-aware when `fold` (the i flag) is set. */
export function literalPredicate(cp, fold) {
  if (!fold) return (other) => other === cp;
  const orbit = new Set(foldOrbit(cp));
  return (other) => orbit.has(other);
}

/** A predicate matching the given ranges, fold-aware when `fold` is set (before any negation). */
export function rangesPredicate(ranges, fold) {
  if (!fold) return (cp) => inRanges(ranges, cp);
  return (cp) => foldOrbit(cp).some((variant) => inRanges(ranges, variant));
}

const unicodeCache = new Map();

/**
 * The predicate of a Unicode group name as Go writes it in \p{...} (one letter, a category, a script,
 * or Any), or null when Go has no such group. A leading ^ in the name is the caller's negation.
 */
export function unicodePredicate(name) {
  if (name === 'Any') return () => true;
  if (unicodeCache.has(name)) return unicodeCache.get(name);
  let predicate = null;
  const forms = name.length <= 2 ? [name] : [name, `sc=${name}`];
  for (const form of forms) {
    try {
      const test = new RegExp(`^\\p{${form}}$`, 'u');
      predicate = (cp) => test.test(String.fromCodePoint(cp));
      break;
    } catch { /* not a group under this form; try the next */ }
  }
  unicodeCache.set(name, predicate);
  return predicate;
}

export const isWordCodePoint = (cp) => inRanges(PERL_CLASSES.w, cp);
