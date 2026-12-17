---
summary: Why the allocation-aware Go defaults hold from the first version - preallocation, values over pointers, strings, interfaces and streams - and how to check what escapes.
rules: ../../skills/code-golang-conventions/SKILL.md
updated: 2026-12-17
---

# Efficient Go by default

Code written with these defaults rarely needs an optimisation pass, and when it does, profiling starts from a clean
baseline. They cost nothing in readability, so they need no benchmark; anything beyond them does
(`code-golang-optimisation`).

Every heap allocation goes through `mallocgc`, which counts toward the next garbage collection, and each collection has
stop-the-world pauses. Stack allocation is a pointer bump with no collector work. Fewer and smaller heap allocations
mean fewer collections and lower latency.

## GO-CONV-14: preallocate

```go
// bad: the slice grows and is copied about log2(n) times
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

## GO-CONV-15: values in collections

`[]Stop` is one block of memory that the collector scans once and the CPU reads in order. `[]*Stop` is one allocation
per item, scattered across the heap, and every pointer is work for the collector. Use pointers only when several
owners share an item or change it in place.

## GO-CONV-16: values or pointers

1. **Pass a struct by pointer only when the pointer does not escape**: do not return it, store it in a long-lived
   container, or send it through an interface or a channel.
2. **Use an escaping pointer only for an object that outlives its stack frame and is made once per process**: the
   config, the server, a service.
3. **Pass primitives and small types by value**: the copy is cheaper than the indirection.
4. **Never return a short-lived pointer for performance**: it moves the value to the heap and is slower than a copy at
   any size.

Check what escapes with `go build -gcflags='-m' ./...`. Common causes: returning a pointer to a local, storing a
value in an interface, a closure capturing a variable, appending past a slice's capacity, sending a pointer on a
channel.

## GO-CONV-17: strings in loops

```go
// bad: parses the format and boxes both values into interfaces for every item
for _, stop := range stops {
	key := fmt.Sprintf("%s-%d", stop.Name, stop.Platform)
	...
}

// good: no format parsing and no boxing into interfaces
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

## GO-CONV-19: streams

```go
// bad: the whole file is in memory twice, as bytes and as values
data, err := os.ReadFile(path)
...
err = json.Unmarshal(data, &positions)

// good: the decoder reads as it goes
file, err := os.Open(path)
...
// close the file and log a close error (GO-ERR-5)
err = json.NewDecoder(file).Decode(&positions)
```
