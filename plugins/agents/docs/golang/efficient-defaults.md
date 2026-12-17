---
summary: Why the allocation-aware Go defaults hold from the first version - preallocation, values over pointers, strings, interfaces and JSON streams - and how to see what escapes.
rules: ../../skills/code-golang-conventions/SKILL.md
updated: 2026-12-17
---

# Efficient Go by default

Code written with these defaults rarely needs an optimisation pass, and when it does, profiling starts from a clean
baseline. They cost nothing in readability, so they need no benchmark; anything beyond them does
(`code-golang-optimisation`).

## Why allocations matter

Every heap allocation goes through `mallocgc` and counts toward the next garbage collection. The collector runs
concurrently with short stop-the-world phases, so the cost of allocating is more GC cycles, more mark assist slowing
the allocating goroutines, and more CPU spent on GC. Stack allocation is a pointer bump that the collector never sees.

To see what escapes to the heap: `go build -gcflags='-m' ./...`. Common causes: returning a pointer to a local, storing
a non-pointer value in an interface, a closure capturing a variable, appending past a slice's capacity, sending a
pointer on a channel. When the callee is inlined, escape analysis can keep a value on the stack after all.

## GO-CONV-14: preallocate

```go
// bad: the slice grows and is copied again and again
var stops []Stop
for _, stopID := range stopIDs {
	stops = append(stops, timetable.Stop(stopID))
}

// good: one allocation
stops := make([]Stop, 0, len(stopIDs))
for _, stopID := range stopIDs {
	stops = append(stops, timetable.Stop(stopID))
}
```

`lo.Map(stopIDs, …)` preallocates too, so the `lo` form is as good.

## GO-CONV-15: values in collections

`[]Stop` is one allocation that the CPU reads in order; if `Stop` holds no pointers, the collector does not scan it at
all. `[]*Stop` is one allocation per item, scattered across the heap, and every pointer is work for the collector.

## GO-CONV-16: values or pointers

A copy of a small struct is cheaper than following a pointer to it. A pointer that escapes moves the value to the heap,
which costs more than the copy it saves. Services and the config are the exception: they are made once per process
and shared, so their constructors return pointers (GO-STR-10).

## GO-CONV-17: strings in loops

```go
// bad: parses the format and boxes both values into interfaces for every item
for _, stop := range stops {
	key := fmt.Sprintf("%s-%d", stop.Name, stop.Platform)
	...
}

// good
for _, stop := range stops {
	key := stop.Name + "-" + strconv.Itoa(stop.Platform)
	...
}

// a string that grows across a loop: strings.Builder, not +=, which copies the whole string each time
var summary strings.Builder
for _, stop := range stops {
	summary.WriteString(stop.Name)
	summary.WriteByte('\n')
}
```

## GO-CONV-19: JSON streams

```go
// bad: Decode of the whole array reads all of it into memory first, just like os.ReadFile
err = json.NewDecoder(file).Decode(&positions)

// good: one position in memory at a time
decoder := json.NewDecoder(file)
if _, err := decoder.Token(); err != nil { // the opening [
	return fmt.Errorf("decoder.Token [path='%s']: %w", path, err)
}
for decoder.More() {
	var position Position
	if err := decoder.Decode(&position); err != nil {
		return fmt.Errorf("decoder.Decode [path='%s']: %w", path, err)
	}
	tracker.Add(position)
}
```

For JSON Lines, `bufio.Scanner` reads one line at a time. It fails on lines over 64 KiB unless you call
`scanner.Buffer`, and its error comes from `scanner.Err()` after the loop, which must be checked (GO-ERR-5).
