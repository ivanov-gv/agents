---
name: code-golang-optimisation
description: Optimisation guidelines specific for Golang code. Read before refactoring and optimising any Golang code.
---

# Go optimisation

Start from the defaults every Go change already follows: GO-CONV-14 to GO-CONV-19 in `code-golang-conventions`, with
their reasons in [efficient defaults](../../docs/golang/efficient-defaults.md). Check the code against them first; a
missing default is the cheapest fix. Everything below changes code for measured speed, so it follows the workflow in
`code-general-optimisation`: a benchmark before and after.

Main concerns: execution time and memory used.

## Find the cost

- CPU and heap profiles: `go test -bench . -benchmem -cpuprofile cpu.out -memprofile mem.out`, then `go tool pprof`.
- What escapes to the heap: `go build -gcflags='-m' ./...`.
- Allocations per operation: `-benchmem`, or `testing.AllocsPerRun` in a test that guards a hot path.

## Reduce the cost

- Reuse frequently allocated, short-lived objects (buffers, request objects) with `sync.Pool`, and reset them before
  putting them back.
- Remove escapes the `-m` output shows on hot paths: return values instead of pointers, avoid capturing closures and
  interface conversions in the loop.
- Reuse slices across iterations with `slice = slice[:0]` when the old contents are no longer needed.
- Fewer allocations mean fewer garbage collections and shorter stop-the-world pauses; measure latency, not only
  throughput.
