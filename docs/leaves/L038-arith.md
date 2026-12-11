# L038-arith

`plus`, `minus`, `mul`, `div` and `rem` — the `+ - * / %` operators and unary minus — as OPA v1.23.0
answers them (`topdown/arithmetic.go` over `math/big`), with `add`, `subtract`, `multiply` and `divide`
exported for the leaves that build on them.

Two integer operands stay exact at any size. Anything else is computed as a binary float of 64 bits of
precision: each operand read at that precision, the result rounded to it, and printed as Go prints such
a float — an integer value in full (its shortest digits padded with zeros), otherwise the shortest
decimal that reads back to the same float, in exponent form outside [1e-4, 1e6). So `1 / 3` is
`0.33333333333333333334`, `0.3 - 0.1` is `0.20000000000000000002`, and `1e100 + 1` keeps its final 1.
Division by zero is `div: divide by zero`. `rem` is integer-only (`rem: modulo on floating-point
number`, `rem: modulo by zero`), its sign the dividend's. `minus` on two sets is set difference; a
mismatched pair is the usual operand type error (`minus: operand 2 must be set but got number`, and
`minus: operand 1 must be one of {number, set} but got string`).

The evaluator's stopgap for these five names (`SIMPLE_BUILTINS` in L005-eval, which left set difference
undefined and printed some results inexactly) is retired by this module, as L015-compare retires its
six, so the builtin table is what answers.
