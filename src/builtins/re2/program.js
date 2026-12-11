// L073-re2 engine core: the parsed pattern compiled to a Thompson NFA program and run by a Pike VM,
// so matching is Go's leftmost-first (Perl-like) semantics in linear time, captures included, with no
// backtracking. A thread list is kept in priority order; when a thread reaches Match, lower-priority
// threads are cut and higher ones run on, which is exactly RE2's preference order.

import { isWordCodePoint } from './classes.js';
import { RegexParseError } from './parse.js';

const MAX_PROGRAM = 100000;

class Compiler {
  constructor() {
    this.program = [];
  }

  emit(instruction) {
    if (this.program.length >= MAX_PROGRAM) {
      throw new RegexParseError('error parsing regexp: expression too large: ``');
    }
    this.program.push(instruction);
    return this.program.length - 1;
  }

  patch(outs, target) {
    for (const out of outs) this.program[out.ins][out.field] = target;
  }

  single(instruction) {
    const ins = this.emit(instruction);
    return { start: ins, outs: [{ ins, field: 'x' }] };
  }

  concat(a, b) {
    if (a === null) return b;
    this.patch(a.outs, b.start);
    return { start: a.start, outs: b.outs };
  }

  compile(node) {
    switch (node.t) {
      case 'empty': return this.single({ op: 'jmp', x: -1 });
      case 'char': return this.single({ op: 'char', pred: node.pred, x: -1 });
      case 'any': return this.single({ op: 'any', newline: node.newline, x: -1 });
      case 'assert': return this.single({ op: 'assert', kind: node.kind, x: -1 });
      case 'cap': {
        const open = this.single({ op: 'save', slot: node.index * 2, x: -1 });
        const body = this.compile(node.node);
        const close = this.single({ op: 'save', slot: node.index * 2 + 1, x: -1 });
        return this.concat(this.concat(open, body), close);
      }
      case 'cat': {
        let fragment = null;
        for (const part of node.parts) fragment = this.concat(fragment, this.compile(part));
        return fragment ?? this.compile({ t: 'empty' });
      }
      case 'alt': return this.alternation(node.parts);
      case 'rep': return this.repetition(node);
      default: throw new RegexParseError('error parsing regexp: expression too large: ``');
    }
  }

  alternation(parts) {
    let fragment = this.compile(parts[parts.length - 1]);
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      const branch = this.compile(parts[i]);
      const split = this.emit({ op: 'split', x: branch.start, y: fragment.start });
      fragment = { start: split, outs: [...branch.outs, ...fragment.outs] };
    }
    return fragment;
  }

  // node{min,max}: min mandatory copies, then a star (unbounded) or nested optionals (bounded).
  repetition(node) {
    let fragment = null;
    for (let i = 0; i < node.min; i += 1) fragment = this.concat(fragment, this.compile(node.node));
    if (node.max === Infinity) {
      if (node.min === 0) return this.star(node);
      return this.concat(fragment, this.star(node));
    }
    let optional = null;
    for (let i = node.min; i < node.max; i += 1) {
      const body = this.compile(node.node);
      const split = this.emit({ op: 'split', x: -1, y: -1 });
      const entry = { start: split, outs: [{ ins: split, field: node.greedy ? 'y' : 'x' }, ...body.outs] };
      this.program[split][node.greedy ? 'x' : 'y'] = body.start;
      optional = optional === null ? entry : this.concat(optional, entry);
      // Each optional copy guards the next: its skip edge and its body both reach the next copy,
      // which concat's patching of the accumulated outs achieves.
    }
    if (optional === null) return fragment ?? this.compile({ t: 'empty' });
    return fragment === null ? optional : this.concat(fragment, optional);
  }

  star(node) {
    const split = this.emit({ op: 'split', x: -1, y: -1 });
    const body = this.compile(node.node);
    this.program[split][node.greedy ? 'x' : 'y'] = body.start;
    this.patch(body.outs, split);
    return { start: split, outs: [{ ins: split, field: node.greedy ? 'y' : 'x' }] };
  }

  finish(node) {
    const open = this.single({ op: 'save', slot: 0, x: -1 });
    const body = this.compile(node);
    const close = this.single({ op: 'save', slot: 1, x: -1 });
    const match = this.emit({ op: 'match' });
    this.patch(this.concat(this.concat(open, body), close).outs, match);
    return { program: this.program, start: open.start };
  }
}

function assertHolds(kind, cps, pos) {
  switch (kind) {
    case 'bot': return pos === 0;
    case 'eot': return pos === cps.length;
    case 'bol': return pos === 0 || cps[pos - 1] === 0x0a;
    case 'eol': return pos === cps.length || cps[pos] === 0x0a;
    case 'wordB':
    case 'notWordB': {
      const before = pos > 0 && isWordCodePoint(cps[pos - 1]);
      const after = pos < cps.length && isWordCodePoint(cps[pos]);
      return kind === 'wordB' ? before !== after : before === after;
    }
    default: return false;
  }
}

function capturedLength(caps) {
  let total = 0;
  for (let slot = 2; slot + 1 < caps.length; slot += 2) {
    if (caps[slot] >= 0 && caps[slot + 1] >= caps[slot]) total += caps[slot + 1] - caps[slot];
  }
  return total;
}

class Machine {
  constructor(program, start, groups) {
    this.program = program;
    this.start = start;
    this.slots = (groups + 1) * 2;
  }

  // Epsilon closure: adds char/any/match threads reachable from pc, in priority order. A pc is
  // revisited only with different captures (an empty loop iteration still sets its group, as RE2
  // does), and only the first thread at each pc is kept: it is the highest-priority one.
  addThread(list, visited, pc, pos, caps, cps, viaRevisit = false) {
    const key = caps.join(',');
    let seen = visited.get(pc);
    if (seen === undefined) { seen = new Set(); visited.set(pc, seen); }
    if (seen.has(key) || visited.size > 4096) return;
    const instruction = this.program[pc];
    if (instruction.op === 'split' && seen.size > 0) viaRevisit = true;
    seen.add(key);
    switch (instruction.op) {
      case 'jmp':
        this.addThread(list, visited, instruction.x, pos, caps, cps, viaRevisit);
        break;
      case 'split':
        this.addThread(list, visited, instruction.x, pos, caps, cps, viaRevisit);
        this.addThread(list, visited, instruction.y, pos, caps, cps, viaRevisit);
        break;
      case 'save': {
        const next = caps.slice();
        next[instruction.slot] = pos;
        this.addThread(list, visited, instruction.x, pos, next, cps, viaRevisit);
        break;
      }
      case 'assert':
        if (assertHolds(instruction.kind, cps, pos)) {
          this.addThread(list, visited, instruction.x, pos, caps, cps, viaRevisit);
        }
        break;
      default: {
        const existing = list.find((thread) => thread.pc === pc);
        if (existing === undefined) {
          list.push({ pc, caps, viaRevisit });
        } else if (instruction.op === 'match' && existing.viaRevisit && !viaRevisit
          && capturedLength(caps) > capturedLength(existing.caps)) {
          // An empty final loop iteration must not overwrite the last consuming iteration's captures.
          existing.caps = caps;
          existing.viaRevisit = false;
        }
      }
    }
  }

  // The best (leftmost-first) match starting exactly at startPos, as capture slots, or null.
  runAt(cps, startPos) {
    let current = [];
    this.addThread(current, new Map(), this.start, startPos, new Array(this.slots).fill(-1), cps);
    let best = null;
    for (let pos = startPos; ; pos += 1) {
      const next = [];
      const visited = new Map();
      for (const thread of current) {
        const instruction = this.program[thread.pc];
        if (instruction.op === 'match') {
          best = thread.caps;
          break; // lower-priority threads are cut; higher ones already queued run on
        }
        if (pos < cps.length && this.consumes(instruction, cps[pos])) {
          this.addThread(next, visited, instruction.x, pos + 1, thread.caps, cps);
        }
      }
      if (pos >= cps.length || next.length === 0) return best;
      current = next;
    }
  }

  consumes(instruction, cp) {
    if (instruction.op === 'char') return instruction.pred(cp);
    if (instruction.op === 'any') return instruction.newline || cp !== 0x0a;
    return false;
  }

  /** Capture slots of the leftmost-first match at or after fromPos (code point index), or null. */
  search(cps, fromPos) {
    for (let start = fromPos; start <= cps.length; start += 1) {
      const caps = this.runAt(cps, start);
      if (caps !== null) return caps;
    }
    return null;
  }
}

export function compileProgram(node, groups) {
  const compiler = new Compiler();
  const { program, start } = compiler.finish(node);
  return new Machine(program, start, groups);
}
