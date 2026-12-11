// The document levels a ref head builds (see ../ref-heads.js): one point of the document as the
// sources that define it -- complete leaves, partial-object entries, set elements and the entries
// below it -- and how they merge, conflict, and answer a demanded key.

import { CODES, regoError } from '../../core/errors.js';
import { equal, isSet, keyOf, objectOf, setOf } from '../../core/value.js';
import { valueStep } from '../../eval/eval/lookup.js';

const conflict = () => regoError(CODES.evalConflict, 'object keys must be unique');

function emptyLevel() {
  return {
    leaves: [], entryLeaves: [], setElems: [], setWholes: [], entries: new Map(), defined: false, whole: undefined,
  };
}

function entryOf(level, key) {
  const id = keyOf(key);
  let entry = level.entries.get(id);
  if (entry === undefined) {
    entry = { key, levels: [], recipes: [] };
    level.entries.set(id, entry);
  }
  return entry;
}

// Inserts one contribution: `path` of keys below `level`, ending in a leaf value, a set element or
// a partial-object entry value.
function insert(level, path, type, value, order = 0) {
  if (path.length === 0) {
    if (type === 'set') level.setElems.push(value);
    else level.leaves.push({ value, order });
    level.defined = true;
    return;
  }
  const entry = entryOf(level, path[0]);
  if (type !== 'entry') entry.refOrder = Math.max(entry.refOrder ?? -1, order);
  let sub = entry.levels[0];
  if (sub === undefined) {
    sub = emptyLevel();
    sub.defined = true;
    entry.levels.push(sub);
  }
  if (path.length === 1 && type === 'entry') {
    sub.entryLeaves.push({ value, order });
    sub.defined = true;
    return;
  }
  insert(sub, path.slice(1), type, value, order);
}

function mergeLevels(a, b) {
  const out = emptyLevel();
  out.leaves = [...a.leaves, ...b.leaves];
  out.entryLeaves = [...a.entryLeaves, ...b.entryLeaves];
  out.setElems = [...a.setElems, ...b.setElems];
  out.setWholes = [...a.setWholes, ...b.setWholes];
  out.defined = a.defined || b.defined;
  out.whole = a.whole ?? b.whole;
  out.childSource = a.childSource || b.childSource;
  for (const src of [a, b]) {
    for (const entry of src.entries.values()) {
      const into = entryOf(out, entry.key);
      into.levels.push(...entry.levels);
      into.recipes.push(...entry.recipes);
      into.refOrder = Math.max(into.refOrder ?? -1, entry.refOrder ?? -1);
      into.child = into.child || entry.child;
      into.childOrder = Math.min(into.childOrder ?? Infinity, entry.childOrder ?? Infinity);
    }
  }
  return out;
}

// The level an entry gives under the demanded keys below it.
function materialize(entry, demand) {
  let level = emptyLevel();
  for (const sub of entry.levels) level = mergeLevels(level, sub);
  for (const recipe of entry.recipes) level = mergeLevels(level, recipe(demand));
  if (entry.recipes.length > 0) level.childSource = true;
  return level;
}

function setValues(level) {
  return [...level.setElems, ...level.setWholes.flatMap((s) => [...s.values()])];
}

function hasSet(level) {
  return level.setElems.length > 0 || level.setWholes.length > 0;
}

// The whole value of a level, or undefined when nothing defines it.
function wholeLevel(level) {
  if (level.whole !== undefined) return level.whole;
  const leaves = [...level.leaves.map((e) => e.value), ...level.entryLeaves.map((e) => e.value)];
  if (leaves.length > 0) {
    if (level.entries.size > 0) {
      // A partial-object entry written after the ref rules that build the same key merges when it
      // gives the whole document they build; written before them, it is the conflict above.
      const entries = [...level.entries.values()];
      const refOnly = level.leaves.length === 0 && !level.childSource && entries.every((e) => !e.child && e.recipes.length === 0);
      const after = level.entryLeaves.every((e) => entries.every((en) => e.order > (en.refOrder ?? -1)));
      if (!refOnly || !after) throw conflict();
      const built = objectOf(entries.map((e) => [e.key, wholeLevel(materialize(e, []))])
        .filter(([, v]) => v !== undefined));
      if (leaves.some((v) => !equal(v, built))) throw conflict();
      return leaves[0];
    }
    const [first] = leaves;
    if (hasSet(level)) {
      const asSet = setOf(setValues(level));
      if (!isSet(first) || !equal(first, asSet) || leaves.some((v) => !equal(v, first))) throw conflict();
      return first;
    }
    if (leaves.some((v) => !equal(v, first))) throw conflict();
    return first;
  }
  if (hasSet(level)) {
    if (level.entries.size > 0) throw conflict();
    return setOf(setValues(level));
  }
  const pairs = [];
  for (const entry of level.entries.values()) {
    const value = wholeLevel(materialize(entry, []));
    if (value !== undefined) pairs.push([entry.key, value]);
  }
  if (pairs.length === 0 && !level.defined) return undefined;
  return objectOf(pairs);
}

function levelDefined(level, demand = []) {
  if (level.whole !== undefined || level.leaves.length > 0 || level.entryLeaves.length > 0 || hasSet(level)) return true;
  if (level.defined && level.entries.size === 0) return true;
  if (demand.length > 0) {
    const entry = level.entries.get(keyOf(demand[0]));
    return entry !== undefined && levelDefined(materialize(entry, demand.slice(1)), demand.slice(1));
  }
  for (const entry of level.entries.values()) {
    if (levelDefined(materialize(entry, []))) return true;
  }
  return false;
}

function plainLevel(value) {
  const level = emptyLevel();
  level.leaves.push({ value, order: -1 });
  level.defined = true;
  return level;
}

// The level below `level` at `key`, or undefined. `demand` is the demanded keys below that.
function lookupLevel(level, key, demand) {
  const entry = level.entries.get(keyOf(key));
  const internal = entry === undefined ? null : materialize(entry, demand);
  const internalDefined = internal !== null && levelDefined(internal, demand);
  const leaves = [...level.leaves.map((e) => e.value), ...level.entryLeaves.map((e) => e.value)];
  if (level.entryLeaves.length > 0 && internalDefined) {
    const entries = [...level.entries.values()];
    const refOnly = level.leaves.length === 0 && !level.childSource && entries.every((e) => !e.child && e.recipes.length === 0);
    const after = level.entryLeaves.every((e) => entries.every((en) => e.order > (en.refOrder ?? -1)));
    const built = refOnly && after
      ? objectOf(entries.map((e) => [e.key, wholeLevel(materialize(e, []))]).filter(([, v]) => v !== undefined))
      : undefined;
    if (built === undefined || leaves.some((v) => !equal(v, built))) throw conflict();
  }
  if (leaves.length > 0) {
    // A complete value written after a rule-built document under the same key conflicts with it
    // even where they agree; written before it, reading inside the value is ordinary.
    if (internalDefined && entry?.child && level.leaves.some((e) => e.order > (entry.childOrder ?? Infinity))) {
      throw conflict();
    }
    const [first] = leaves;
    if (leaves.some((v) => !equal(v, first))) throw conflict();
    const step = valueStep(first, key);
    if (step !== undefined) {
      const sub = plainLevel(step);
      return internal === null ? sub : mergeLevels(sub, internal);
    }
    if (internalDefined) throw conflict();
    return undefined;
  }
  if (hasSet(level)) {
    const inSet = setValues(level).find((v) => equal(v, key));
    if (inSet !== undefined) return plainLevel(inSet);
    return internalDefined ? internal : undefined;
  }
  return internalDefined ? internal : undefined;
}


export { emptyLevel, entryOf, hasSet, insert, levelDefined, lookupLevel, materialize, mergeLevels, setValues, wholeLevel };
