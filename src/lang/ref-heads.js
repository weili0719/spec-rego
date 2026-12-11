// L018-ref-heads: General ref heads: `p.q[x].r := v`, `a.b contains x`, variables anywhere in a head
// (DESIGN.md "Rules and documents").
//
// A ref rule set sits at the ground prefix of its heads (`p` for `p[q].r`, `p.q` for `p.q[x].r`) and
// its document is the nested object those heads build: each definition instance contributes a leaf
// value (or a set element, for `contains`) at the path its head segments take, merged with the
// documents of the tree nodes below it and with any partial-object rules at the same node. Two
// contributions that give one key different complete values, a complete value beside a document
// built under it, or a set beside an object, are OPA's eval_conflict_error "object keys must be
// unique"; a set leaf merges only with set leaves of the same elements.
//
// Reading is demand-driven, as OPA's is: a ref that names a key under a ref document evaluates only
// the definitions that can give that key (the demanded keys are matched against the head segments
// before the body runs), so a conflict or a builtin error in another branch is not seen. A ref that
// stops at the document, or ranges over it with a variable, takes the whole merged value.

import { Env } from '../core/env.js';
import { CODES, RegoError, regoError } from '../core/errors.js';
import { evalBody, evaluate, intercept, match } from '../core/eval.js';
import { defineRule, ruleOf } from '../core/registry.js';
import { childOf, nodeAt } from '../core/rule-tree.js';
import { refPathText } from '../core/text.js';
import { baseStep, valueStep, walkWithStep } from '../eval/eval/lookup.js';
import { emptyLevel, entryOf, insert, lookupLevel, wholeLevel } from './ref-heads/level.js';
import './ref-heads/checks.js';

const isBuiltinError = (err) => err instanceof RegoError
  && (err.code === CODES.evalType || err.code === CODES.evalBuiltin);

// Runs `run`, setting a builtin's error aside as the other rule evaluators do: undefined for that
// call unless strict, when it stops the query.
function guarded(ctx, run) {
  try {
    run();
  } catch (err) {
    if (!isBuiltinError(err)) throw err;
    ctx.builtinErrors.push(err);
    if (ctx.strict) throw err;
  }
}

// ---- generating a node's rule contributions ----

const active = new WeakMap();

function leadingScalars(rule) {
  let n = 0;
  while (n < rule.ref.path.length && rule.ref.path[n].kind === 'Scalar') n += 1;
  return n;
}

function headText(node, rule) {
  const rel = rule.ref.path.slice(leadingScalars(rule));
  const seg = (s) => (s.kind === 'Scalar' && typeof s.value === 'string' ? `.${s.value}` : `[${s.text}]`);
  return refPathText(node.path) + rel.map(seg).join('');
}

// The head segments of `rule` below its rule-set node, and what its instance contributes there.
function shapeOf(rule) {
  if (rule.kind === 'ref') return { rel: rule.ref.path.slice(leadingScalars(rule)), type: rule.key !== null ? 'set' : 'leaf' };
  if (rule.kind === 'object') return { rel: [rule.key], type: 'entry' };
  if (rule.kind === 'set') return { rel: [], type: 'set' };
  return { rel: [], type: 'leaf' };
}

function* demandedEnvs(rel, demand, ctx) {
  let envs = [Env.of(ctx)];
  for (let i = 0; i < Math.min(rel.length, demand.length); i += 1) {
    envs = envs.flatMap((env) => [...match(rel[i], demand[i], env)]);
    if (envs.length === 0) return;
  }
  yield* envs;
}

function headTerms(rule, rel) {
  const tail = rule.kind === 'set' || (rule.kind === 'ref' && rule.key !== null) ? rule.key : rule.value;
  return tail === null ? rel : [...rel, tail];
}

function* termValues(terms, env, i = 0, acc = []) {
  if (i === terms.length) {
    yield acc;
    return;
  }
  for (const [value, e] of evaluate(terms[i], env)) yield* termValues(terms, e, i + 1, [...acc, value]);
}

function generateRule(node, rule, demand, ctx, level, order) {
  const { rel, type } = shapeOf(rule);
  const terms = headTerms(rule, rel);
  for (const start of demandedEnvs(rel, demand, ctx)) {
    guarded(ctx, () => {
      for (const env of evalBody(rule.body, start)) {
        guarded(ctx, () => {
          for (const values of termValues(terms, env)) {
            const path = values.slice(0, rel.length);
            const value = terms.length > rel.length ? values[rel.length] : true;
            insert(level, path, type, value, order);
          }
        });
      }
    });
  }
}

const orderOf = (rule) => (rule.module ?? 0) * 1000000 + (rule.line ?? 0);

function subtreeOrder(node) {
  let best = Infinity;
  for (const rule of node.rules?.rules ?? []) best = Math.min(best, orderOf(rule));
  for (const child of node.children.values()) best = Math.min(best, subtreeOrder(child));
  return best;
}

function generateRules(node, demand, ctx) {
  let stack = active.get(ctx);
  if (stack === undefined) {
    stack = [];
    active.set(ctx, stack);
  }
  if (stack.includes(node)) {
    const rule = node.rules.rules.find((r) => r.kind === 'ref') ?? node.rules.rules[0];
    const text = headText(node, rule);
    throw regoError(CODES.recursion, `rule ${text} is recursive: ${text} -> ${text}`);
  }
  stack.push(node);
  try {
    const level = emptyLevel();
    level.defined = true;
    for (const rule of node.rules.rules) generateRule(node, rule, demand, ctx, level, orderOf(rule));
    return level;
  } finally {
    stack.pop();
  }
}

// ---- a tree node as a level ----

function isDefaultOnly(node) {
  return node.rules !== null && node.rules.rules.length === 0 && node.rules.default !== null;
}

function levelFromNode(node, demand, ctx) {
  const rs = node.rules;
  if (rs !== null && rs.kind === 'function') return emptyLevel();
  if (rs !== null && rs.kinds.size === 1 && rs.kind === 'complete') {
    const level = emptyLevel();
    const value = ruleOf('complete').value(rs, ctx);
    if (value !== undefined) level.leaves.push({ value, order: Math.min(...rs.rules.map(orderOf)) });
    level.defined = value !== undefined;
    return level;
  }
  if (rs !== null && rs.kinds.size === 1 && rs.kind === 'set') {
    const level = emptyLevel();
    level.setWholes.push(ruleOf('set').value(rs, ctx));
    level.defined = true;
    return level;
  }
  const partial = rs !== null && (rs.kinds.has('ref') || rs.kinds.has('object'));
  const level = partial ? generateRules(node, demand, ctx) : emptyLevel();
  if (rs === null) level.defined = true;
  for (const child of node.children.values()) {
    if (child.rules?.kind === 'function') continue;
    if (partial && isDefaultOnly(child)) continue;
    const entry = entryOf(level, child.key);
    entry.child = true;
    entry.childOrder = Math.min(entry.childOrder ?? Infinity, subtreeOrder(child));
    entry.recipes.push((sub) => levelFromNode(child, sub, ctx));
  }
  return level;
}

// ---- demand-driven reading ----

function groundKeys(path, from, env) {
  const keys = [];
  for (let i = from; i < path.length; i += 1) {
    const seg = path[i];
    if (seg.kind === 'Scalar') keys.push(seg.value);
    else if (seg.kind === 'Var' && env.isBound(seg.name)) keys.push(env.lookup(seg.name));
    else break;
  }
  return keys;
}

function* walkLevel(level, path, idx, env, base) {
  if (idx === path.length) {
    const value = wholeLevel(level);
    if (value !== undefined) yield [value, env];
    return;
  }
  const seg = path[idx];
  if (seg.kind === 'Var' && !env.isBound(seg.name)) {
    const value = wholeLevel(level);
    if (value !== undefined) yield* walkWithStep(value, path, idx, env, valueStep);
    return;
  }
  for (const [key, e] of evaluate(seg, env)) {
    const sub = lookupLevel(level, key, groundKeys(path, idx + 1, e));
    const baseChild = base === undefined ? undefined : baseStep(base, key);
    if (sub !== undefined) yield* walkLevel(sub, path, idx + 1, e, baseChild);
    else if (baseChild !== undefined) yield* walkWithStep(baseChild, path, idx + 1, e, baseStep);
  }
}

const subtreeRef = new WeakMap();

function hasRefBelow(node) {
  let known = subtreeRef.get(node);
  if (known === undefined) {
    known = (node.rules?.kinds.has('ref') ?? false)
      || [...node.children.values()].some((child) => hasRefBelow(child));
    subtreeRef.set(node, known);
  }
  return known;
}

function isOpenComposite(seg, env) {
  if (!['ArrayTerm', 'ObjectTerm', 'SetTerm'].includes(seg.kind)) return false;
  const stack = [seg];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.kind === 'Var' && !env.isBound(node.name)) return true;
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) stack.push(...value.filter((v) => v !== null && typeof v === 'object'));
      else if (value !== null && typeof value === 'object' && value.kind !== undefined) stack.push(value);
    }
  }
  return false;
}

// Whether this leaf reads `ref` itself: a data ref whose path reaches a ref rule set, or stops at
// or ranges over a document that holds one. A path that leaves the rule tree before any ref rule
// set (a base document, a virtual package) is the evaluation core's, as is a composite key with an
// unbound variable, which the collections leaf spells out and re-asks here with a plain variable.
function ours(ref, env) {
  if (ref.head.kind !== 'Var' || ref.head.name !== 'data' || env.isBound('data')) return false;
  if (ref.path.some((seg) => isOpenComposite(seg, env))) return false;
  let node = env.ctx.program.tree;
  let passedRef = false;
  for (const seg of ref.path) {
    if (node.rules?.kinds.has('ref')) passedRef = true;
    if (!passedRef && !hasRefBelow(node)) return false;
    const key = seg.kind === 'Scalar' ? seg.value
      : seg.kind === 'Var' && env.isBound(seg.name) ? env.lookup(seg.name) : undefined;
    if (key === undefined) return true;
    const child = childOf(node, key);
    if (child === undefined) {
      return passedRef || (node.rules !== null && (node.rules.kinds.has('ref') || node.rules.kinds.has('object')));
    }
    node = child;
  }
  return passedRef || hasRefBelow(node);
}

intercept('node', 'Ref', (ref, env, next) => {
  if (!ours(ref, env)) return next();
  const demand = groundKeys(ref.path, 0, env);
  const level = levelFromNode(env.ctx.program.tree, demand, env.ctx);
  return walkLevel(level, ref.path, 0, env, env.ctx.data);
});

function refValue(rs, ctx) {
  const node = nodeAt(ctx.program.tree, rs.path);
  return wholeLevel(levelFromNode(node, [], ctx));
}

function refLookup(rs, key, ctx) {
  const node = nodeAt(ctx.program.tree, rs.path);
  const sub = lookupLevel(levelFromNode(node, [key], ctx), key, []);
  return sub === undefined ? undefined : wholeLevel(sub);
}

defineRule('ref', { value: refValue, lookup: refLookup });
