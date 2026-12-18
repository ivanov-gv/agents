---
name: code-golang-optimisation
description: Optimisation guidelines specific for Golang code. Read before refactoring and optimising any Golang code.
---

# Go optimisation

Start from the defaults every Go change already follows: GO-CONV-14 to GO-CONV-19 in `code-golang-conventions`, with
their reasons in [efficient defaults](../code-golang-conventions/references/efficient-defaults.md). Check the code against them first; a
missing default is the cheapest fix. Everything below changes code for measured speed, so it follows the workflow in
`code-general-optimisation`: a benchmark before and after.

Main concerns: execution time and memory used.

## Find the cost

- CPU and heap profiles: `go test -bench . -benchmem -cpuprofile cpu.out -memprofile mem.out`, then `go tool pprof`.
- What escapes to the heap and why it costs: [efficient defaults](../code-golang-conventions/references/efficient-defaults.md#why-allocations-matter).
- Allocations per operation: `-benchmem`, or `testing.AllocsPerRun` in a test that guards a hot path.

## Reduce the cost

- Reuse frequently allocated, short-lived objects (buffers, request objects) with `sync.Pool`, and reset them before
  putting them back.
- Remove the escapes the `-m` output shows on hot paths, beyond what GO-CONV-16 and GO-CONV-18 already cover: capturing
  closures in the loop, appends past capacity.
- Reuse slices across iterations with `slice = slice[:0]` when the old contents are no longer needed.
- Measure latency as well as throughput: allocation cost shows as GC cycles and mark assist on the request path.
