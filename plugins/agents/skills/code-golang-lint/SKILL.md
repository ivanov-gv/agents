---
name: code-golang-lint
description: Linting Golang source code with golangci-lint. Use for configuring and running the linter and fixing its findings.
---

# Linting

Project instructions win where they differ: follow them and report the conflict as a warning.

## Rules

- **GO-LINT-1** Run `golangci-lint run ./...` and fix every finding before committing; CI runs the same linter and
  blocks the merge.
- **GO-LINT-2** `.golangci.yml` has no global exceptions, ignored rules or suppression lists: every rule applies
  everywhere.
- **GO-LINT-3** Fix a finding rather than suppress it. A false positive is suppressed on its exact line, with the
  linter's name and the reason: `//nolint:mnd // split into host:path`, never a bare `//nolint`.
- **GO-LINT-4** A number with a meaning someone might look for or change is a named constant. `//nolint:mnd` is only
  for structural numbers such as split counts and the length checks that mirror them.
- **GO-LINT-5** `mnd` ignores 0 and 1, so a gocritic `ruleguard` rule reports reads of `x[0]` and `x[len(x)-1]` on
  slices (GO-CONV-6). Add it when a project lacks it. A write to the first or last element is not a read:
  `//nolint:gocritic // write`.
- **GO-LINT-6** Enable `prealloc` and `perfsprint` (with its `strconcat` check): they catch the simple cases of
  GO-CONV-14 and GO-CONV-17.

## Examples

### GO-LINT-4: constant or nolint

```go
const deviceFlowPollInterval = 5 * time.Second // RFC 8628 §3.5
const configDirPermissions = 0700               // owner-only access
const defaultPageSize = 20

parts := strings.SplitN(remote, ":", 2) //nolint:mnd // split into host:path
if len(parts) != 2 {                    //nolint:mnd // expect host and path
```

If the only name you can find is `two` or `splitCount`, the number is structural.

### GO-LINT-5: the ruleguard rule

```go
//go:build ruleguard

package gorules

import "github.com/quasilyte/go-ruleguard/dsl"

func firstAndLast(m dsl.Matcher) {
	m.Match(`$x[0]`).Where(m["x"].Type.Underlying().Is(`[]$_`)).Report(`use lo.First($x) (GO-CONV-6)`)
	m.Match(`$x[len($x)-1]`).Where(m["x"].Type.Underlying().Is(`[]$_`)).Report(`use lo.Last($x) (GO-CONV-6)`)
}
```

Enable it in golangci-lint v2's `.golangci.yml` under `gocritic` with `enabled-checks: [ruleguard]` and
`settings.ruleguard.rules: "${base-path}/gorules/*.go"`.
