---
name: code-general
description: Read before doing any coding related tasks like editing, writing, reviewing code, etc.
---

# Coding

Project instructions win where they differ: follow them and report the conflict as a warning.

## Rules

- **GEN-1** Name the concept at the level the code works at: shared code uses the general idea, a concrete case appears
  only where the code depends on it. Test: if another kind were added, would this name become wrong?
- **GEN-2** Never use two words to encode a difference (`vehicle` for the current position, `bus` for the remembered
  one); state the difference in the name (`currentVehicle`, `previousVehicle`).
- **GEN-3** Give a sub-expression with a meaning its own named local variable instead of chaining or nesting calls.
- **GEN-4** Never extract a one-time, one-line construction into a helper function; a local variable names it. A
  function is for logic used in several places or complex enough to reason about alone.
- **GEN-5** Store each fact once and derive the rest where it is read. Never keep a copy or a derived value that can
  disagree with its source.
- **GEN-6** Never hide a wrong value with an override, a display-only field, a rule by name, a tolerance or a check that
  two copies agree. Fix the source, or leave the problem visible and report it.
- **GEN-7** Work per run must not grow with history: compare a release with the one before it, not with every earlier
  release.
- **GEN-8** Names are whole words a reader understands without context: `fileIterator`, not `iter`;
  `ParseTimetable(additionalRoutesHttpPaths ...string)`, not `P(paths ...string)`.
- **GEN-9** Write efficient code from the first version: of two equally clear ways, take the cheaper one without
  measuring. A change that makes code harder to read for speed needs a measurement first (`code-general-optimisation`).
- **GEN-10** Choose the data structure for how it is read: a lookup by key uses a map or an index built once, not a
  search inside a loop. Nested loops over two growing collections need a comment saying why both stay small.
- **GEN-11** Do each piece of work once: compute what does not change before the loop, and read and parse an input
  once. Over I/O or a large input, make one pass where one is enough; `lo` chains over small in-memory collections are
  fine (GO-CONV-7).
- **GEN-12** Reach the network, a database or the disk in batches: when the API has a call for the whole set, use it
  instead of one call per item in a loop. When the combined wait of independent slow calls matters, run them
  concurrently with a limit on how many at once.
- **GEN-13** Every long-lived cache and queue has a size limit, and a rule for what happens when it is full. A
  long-lived object keeps no reference to the data of one request.
- **GEN-14** Stream large data instead of loading it whole, and pass it on without copying.
- **GEN-15** Size a collection when its size is known, and store items flat by value unless they are shared or changed
  in place.

## Examples

### GEN-1, GEN-2: names carry the meaning

A name carries the meaning of the code. If the reader needs the surrounding code or the author to know what a name
means, the meaning is hidden and the name is wrong.

<bad-example>

```go
// shared tracker: a "vehicle" is the current position, a "bus" the remembered one
func matchVehiclesToPreviousBuses(vehicles []Vehicle) map[int]busMatch
```

</bad-example>

<good-example>

```go
// shared tracker: "bus" would be wrong as soon as trains are added
func matchToPreviousVehicles(vehicles []Vehicle) map[int]vehicleMatch
```

</good-example>

### GEN-3: named local variables

Avoid chaining operations or nesting calls when the result has a meaningful name. Each intermediate variable should
express one clear thought; the reader should be able to understand the code by reading it like a sentence.

<bad-example>

```go  
for _, station := range lo.Filter(integration.Stations, func (s integration.StationData, _ int) bool { return !s.Blacklisted }) {
for _, name := range lo.Uniq(lo.Compact([]string{station.Name, station.NameEn, station.NameCyr})) {

```

</bad-example>

<good-example>

```go
nonBlacklistedStations := lo.Filter(integration.Stations, func (s integration.StationData, _ int) bool {
  return !s.Blacklisted
})

for _, station := range nonBlacklistedStations {
  officialNames := lo.Uniq(lo.Compact([]string{station.Name, station.NameEn, station.NameCyr}))
    for _, name := range officialNames {  
```  

</good-example> 

This applies everywhere, not just in tests: if a sub-expression has a name, give it one.

### GEN-4: no helper for a one-time construction

<bad-example>

```go
func newMatcher() *approxmatch.Matcher {
  return approxmatch.NewMatcher(lo.Keys(nameToStationName), nil)
}

matcher := newMatcher()

```

</bad-example>

<good-example>

```go
  matcher := approxmatch.NewMatcher(lo.Keys(nameToStationName), nil)
```

</good-example>

### GEN-12: one call for the set

<bad-example>

```go
for _, stopID := range stopIDs {
	arrivals, err := client.Arrivals(ctx, stopID) // one request per stop
	...
}
```

</bad-example>

<good-example>

```go
arrivals, err := client.ArrivalsForStops(ctx, stopIDs) // one request for all stops
```

</good-example>
