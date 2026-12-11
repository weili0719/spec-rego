# L036-interpolation

Template strings `$"…{expr}…"` and `` $`…` `` (OPA v1.23.0 string interpolation).

- The `$` lexeme scans a whole template into one `template` token: literal parts decoded (the ordinary string
  escapes in the quoted form, `\{` for a literal brace in both forms, no other escapes in the raw form) and
  each `{expr}` kept as source. Brace counting skips strings, raw strings, nested templates and comments.
- The `template` term parser reads each expression source as a one-literal query, so comprehensions, nested
  templates and `with` modifiers inside an expression parse by the ordinary rules. A negation, `some`, `every`,
  unification or assignment in an expression is a parse error, as is an empty expression. A lone `_` part is an
  unsafe variable; a nested `_` outside a comprehension is undeclared.
- The `Template` node evaluates its parts in order: a string value writes itself, any other value its Rego
  text, and an undefined part — including a part whose builtin fails, outside strict mode — writes
  `<undefined>`. A part's `with` modifiers apply in order to that part alone.
- Matching a template against a known string (a function head) requires the literal parts where they stand; an
  unbound variable part takes each substring that lets the rest match, any other part the text its value
  writes, and the body decides among the bindings.
- `internal.template_string(parts)` joins an array of part values the same way.

`src/core/eval.js` also applies every `with` modifier of a literal in order, where it applied only the first,
so a template under several modifiers (OPA's examples) evaluates under all of them.
