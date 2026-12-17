---
name: code-golang-conventions
description: How Go code reads and performs inside a function or type. Naming, mo options instead of pointers, lo and slices helpers, loops, nesting, comments, mutexes, generated data, and allocation-aware defaults. Must use in all Go projects; read before writing, editing, reviewing or refactoring any Go code.
---

# Go conventions

Project instructions win where they differ: follow them and report the conflict as a warning. Errors and logs follow
`code-golang-errors`, packages and types `code-golang-structure`. Examples: [conventions](../../docs/golang/conventions.md),
[efficient defaults](../../docs/golang/efficient-defaults.md).

## Rules

- **GO-CONV-1** A local that would shadow an import or builtin gets a `_` prefix (`_config`, `_app`). An import that
  collides gets a `<purpose>_<package>` alias (`callback_model "…/model/callback"`).
- **GO-CONV-2** IDs are named types (`type StationID int`). A long or frequent map type gets a name
  (`type StationIDToStationMap map[StationID]Stop`).
- **GO-CONV-3** Internal enums use `iota`; values that appear in serialized data are typed string constants.
- **GO-CONV-4** A value that may be unknown is `mo.Option[T]` (`github.com/samber/mo`) in internal structs, never a
  pointer. Never put `omitzero` on an option: mo reports `Some(0)` as zero and the real 0 is dropped.
- **GO-CONV-5** Loop with `range`, not a counter: `for _, stop := range stops`, not `for i := 0; i < len(stops); i++`.
- **GO-CONV-6** Copy with `slices.Clone`. Take the ends with `lo.First` and `lo.Last` (`github.com/samber/lo`), not
  `x[0]` and `x[len(x)-1]`.
- **GO-CONV-7** Use `lo` (`lo.Map`, `lo.Filter`, `lo.Uniq`) where it reads clearer than a loop, and generics for helpers
  reused across map or slice types.
- **GO-CONV-8** Define an interface where it is used, not next to its implementation.
- **GO-CONV-9** Return early with guard clauses; never nest a check that can end the function.
- **GO-CONV-10** Exported and non-obvious functions have a doc comment saying what they do and why; a long function
  marks its steps with short comments.
- **GO-CONV-11** Hold a mutex only inside a small method: `Lock()`, then `defer Unlock()` on the next line, and no
  waiting on the network, a channel or another lock while holding it.
- **GO-CONV-12** Never reach through another struct's unexported fields (`tracker.tracker.state`): add a method. One
  name means one thing in a struct: no field and embedded type both called `tracker`.
- **GO-CONV-13** No embedded JSON or other data parsed at run time: generate Go data into `gen/` at build time.
- **GO-CONV-14** Preallocate when the size is known (GEN-15): `make([]Stop, 0, len(stopIDs))`,
  `make(map[StationID]Stop, len(stations))`. `lo.Map` and `lo.Filter` already do.
- **GO-CONV-15** Collections hold values (GEN-15): `[]Stop`, not `[]*Stop`, unless items are shared or changed in place.
- **GO-CONV-16** Pass primitives and small structs by value. A pointer is for a value the callee changes, a large struct
  read on a hot path where the pointer does not escape, or an object made once per process (config, server, a service
  from GO-STR-10). Never return a pointer to a short-lived value for speed: it usually moves the value to the heap.
- **GO-CONV-17** In per-item loops, join strings and integers with `+` and `strconv`, not `fmt.Sprintf("%s-%d", …)`,
  and grow a string across a loop with `strings.Builder`, never `+=`. `fmt` stays for other verbs (`%q`, `%.2f`,
  padding) and in code that does I/O anyway.
- **GO-CONV-18** On per-item paths, `any` parameters and containers become concrete types or generics: a non-pointer
  value converted to an interface usually escapes to the heap. Calling methods on dependency interfaces (GO-CONV-8) is
  fine.
- **GO-CONV-19** Decode a large JSON array item by item (`decoder.Token`, `decoder.More`, then `decoder.Decode` per
  item), or read JSON Lines, so only one item is in memory at a time. `Decode` of the whole array reads all of it
  first, like `os.ReadFile`.
