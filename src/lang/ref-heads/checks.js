// What the modules stage is told about ref heads: a partial-object rule and a ref rule at one node
// are one document in OPA (`p[q] := 1` beside `p[q].r := 2`), not conflicting rules, while a
// complete, set or function rule beside a ref rule is OPA's conflicting-rules error naming the ref
// head. The stage's own conflict check knows neither, so this review answers for it: a program
// whose only mixed node is object+ref goes on to the checks the refusal cut short, and a genuine
// conflict with a ref head is refused with OPA's message.

import { checkCalls, checkDeclarations } from '../../compiler/modules/calls.js';
import { checkRefs } from '../../compiler/modules/refs.js';
import { checkUnsafe, dotted, ruleSetsInOrder } from '../../compiler/modules/safety.js';
import { onStageError } from '../../core/compile.js';
import { CODES, compileErrors, regoError } from '../../core/errors.js';
import { compareStrings } from '../../core/value.js';

function leadingScalars(rule) {
  let n = 0;
  while (n < rule.ref.path.length && rule.ref.path[n].kind === 'Scalar') n += 1;
  return n;
}

// The ref head of `rule` under its rule-set node, as OPA writes it in the conflict message.
function headTail(rule) {
  return rule.ref.path.slice(leadingScalars(rule))
    .map((seg) => (seg.kind === 'Scalar' && typeof seg.value === 'string' ? `.${seg.value}` : `[${seg.text}]`))
    .join('');
}

function conflictOf(rs) {
  const kinds = rs.kinds;
  const mixed = kinds.size > 1;
  const badDefault = rs.defaults.length === 1 && ![...kinds].every((k) => k === 'complete' || k === 'function');
  if (!mixed && !badDefault) return null;
  const containsRef = rs.rules.some((r) => r.kind === 'ref' && r.key !== null);
  if (mixed && kinds.size === 2 && kinds.has('object') && kinds.has('ref') && !containsRef && rs.defaults.length === 0) return 'allowed';
  return 'conflict';
}

function orderedModules(modules) {
  return modules
    .map((mod, idx) => ({ mod, name: `module-${idx}.rego` }))
    .sort((a, b) => compareStrings(a.name, b.name))
    .map((entry) => entry.mod);
}

// The checks after the conflict family in the modules stage, in its order (recursion is the
// evaluator's own guard for a ref document; the rest are the stage's exported families).
function remainingChecks(program) {
  const ordered = orderedModules(program.modules);
  const families = [
    (errors) => checkDeclarations(ordered, program.query, errors),
    (errors) => checkCalls(ordered, program.tree, program.query, errors, 'targets'),
    (errors) => checkUnsafe(ordered, program.tree, program.query, errors),
    (errors) => checkCalls(ordered, program.tree, program.query, errors, 'kinds'),
    (errors) => checkRefs(ordered, program.tree, program.query, errors),
  ];
  for (const run of families) {
    const errors = [];
    run(errors);
    if (errors.length > 0) throw compileErrors(errors);
  }
}

onStageError((stage, error, program) => {
  if (stage !== 'modules' || program.tree === null) return false;
  if (error?.code === CODES.recursion) {
    // A recursive ref rule is named by its head (`data.test.p[q].r`), not by its rule-set node.
    let message = error.message;
    const visit = (node) => {
      const rule = node.rules?.rules.find((r) => r.kind === 'ref');
      if (rule !== undefined) {
        const text = `${dotted(node.rules.path)}${headTail(rule)}`;
        message = message.split(dotted(node.rules.path)).join(text);
      }
      for (const child of node.children.values()) visit(child);
    };
    visit(program.tree);
    if (message !== error.message) throw regoError(CODES.recursion, message);
    return false;
  }
  if (error?.code !== CODES.type || !error.message?.startsWith('conflicting rules ')) return false;
  const ordered = orderedModules(program.modules);
  let allowed = false;
  for (const { node } of ruleSetsInOrder(ordered, program.tree)) {
    const verdict = conflictOf(node.rules);
    if (verdict === null) continue;
    if (verdict === 'allowed') {
      allowed = true;
      continue;
    }
    const rule = node.rules.rules.find((r) => r.kind === 'ref');
    if (rule === undefined) return false;
    if (rule.key !== null && node.rules.kinds.has('object')) {
      const object = node.rules.rules.find((r) => r.kind === 'object');
      throw regoError(CODES.type, `conflicting rules ${dotted(node.rules.path)}[${object.key.text}] found`);
    }
    const tail = rule.key !== null ? '' : headTail(rule);
    throw regoError(CODES.type, `conflicting rules ${dotted(node.rules.path)}${tail} found`);
  }
  if (!allowed) return false;
  remainingChecks(program);
  return true;
});
