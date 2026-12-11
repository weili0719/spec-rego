# L018-ref-heads: general ref heads

A rule whose head has a variable before the last segment — `p.q[x].r := v`, `a.b contains x` —
is a `ref` rule set at the ground prefix of its heads (`p.q`, `a`). Its document is the nested
object the heads build: each definition instance contributes a leaf value, or a set element for
`contains`, at the path its head segments take. Those contributions merge with the documents of
the tree nodes below the rule set and with any partial-object rules at the same node.

Merging follows OPA v1.23.0. Two contributions that give one key different complete values, a
complete value beside a document built under it, or a set beside an object are the
`eval_conflict_error` "object keys must be unique"; a set leaf merges only with set leaves of the
same elements, and an agreeing complete child merges with the ref contribution it repeats. A
partial-object entry written after the ref rules that build the same key merges when it gives
the whole document they build; written before them it conflicts. A `contains` ref rule beside a
partial-object, complete, set or function rule at one node is a compile-time conflicting-rules
error, as is any ref rule beside a complete, set or function rule; the message names the ref
head. An empty ref document is defined (`{}`), and a segment or value that is undefined
contributes nothing.

Reading is demand-driven, as OPA's is. A ref that names a key under a ref document evaluates only
the definitions that can give that key — the demanded keys are matched against the head segments
before the body runs — so a conflict or a builtin error in another branch is not seen, even under
strict builtin errors. A ref that stops at the document, or ranges over it with a variable,
takes the whole merged value. Any value may be a segment key.

Known limitation: keyword ref heads such as `default.foo contains "a"` or a body reference
`true.foo` are refused by the landed parser core for some keywords (`default`, `else`, `every`,
`false`, `if`, `import`, `in`, `not`, `null`, `some`, `true`); `as.foo`, `contains.foo`,
`package.foo` and `with.foo` read as OPA does. The parser files are outside this leaf's owns, so
the fix belongs to a parser leaf.
