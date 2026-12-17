---
name: code-general-optimisation
description: General optimisation techniques and workflow. Read before any task related to performance, refactoring for speed, or reducing resource usage.
---

# Your algorithm

Code already follows the efficient defaults in `code-general` (GEN-9 to GEN-14) and the language's skill (for Go,
GO-CONV-14 to GO-CONV-19). Check the code against them first: a missing default is the cheapest fix and needs no
benchmark. This workflow is for anything beyond them.

1. Define the problem.
2. Define metrics, write benchmarks to show the problem in numbers.
3. Define the goal. For example, metric 1 must be improved by at least 10%.
4. Define the strategy, step by step.
5. Implement the strategy.
6. Check metrics by running benchmarks.
7. Repeat until satisfied.

# General principles

Every optimisation effort must have a strategy with:

- Measurable metrics and benchmarks
- Concrete plan of implementation
- Clearly defined success criteria

Do not optimise by intuition: a change beyond the defaults that costs readability needs numbers.

General concerns:

- Compile time
- Execution time
- Memory usage

## Compile time

Compile time optimisations are language-specific. Consult the relevant language guide.

## Execution time

Use a CPU profiler to locate the real bottleneck before changing anything, then work top-down:

1. Architecture: synchronous work where asynchronous would do, a missing caching layer.
2. Control and data flow: avoidable blocking, work repeated across requests that GEN-11 does not catch.
3. Implementation: tighten the hot paths the profile shows, with cheaper primitives.

## Memory usage

Use a heap profiler to see what is allocated, how often, and what keeps it alive, then work top-down:

1. Architecture: objects kept alive longer than needed beyond GEN-13, such as global registries or goroutines that
   never end.
2. Data flow: where peak memory comes from; whether GEN-14 can stream it.
3. Data structures: smaller item types, fewer fields, compact encodings beyond GEN-15.
