---
summary: Examples and reasons for the Go conventions - options instead of pointers, guard clauses, step comments and short mutex sections.
rules: ../../skills/code-golang-conventions/SKILL.md
updated: 2026-12-17
---

# Go conventions

## GO-CONV-4: options instead of pointers

```go
// bad: nil means "unknown", and every reader must check it
type Arrival struct {
	DelaySeconds *int
}

// good
type Arrival struct {
	DelaySeconds mo.Option[int]
}
```

A pointer is fine only in the struct of an outside API (`code-golang-structure`, GO-STR-8), where the client maps it
to an option. `omitzero` calls the option's `IsZero`, which is true for `Some(0)`, so a real 0 delay is dropped when
the struct is serialized. `omitempty` does nothing on a struct field and only misleads.

## GO-CONV-9: guard clauses

```go
// bad
func Process(user User, data []int) error {
	if user.IsActive {
		if len(data) > 0 {
			return store(average(data))
		} else {
			return errors.New("no data to process")
		}
	} else {
		return errors.New("user is inactive")
	}
}

// good
func Process(user User, data []int) error {
	if !user.IsActive {
		return ErrInactiveUser
	}
	if len(data) == 0 {
		return ErrNoData
	}
	return store(average(data))
}
```

## GO-CONV-10: comments that read as steps

```go
// ReadSchedule reads the timetable from the archive for the trip planner, with platform numbers added
func ReadSchedule() {
	// read from the archive
	...
	// convert to the timetable
	...
	// validate for the trip planner
	...
	// add platform numbers
	...
}
```

A reviewer reads the comments first; they must say what the next lines do and why.

## GO-CONV-11: short mutex sections

```go
// bad: an unlock on each branch
func (f *Feed) Current() Snapshot {
	f.mutex.Lock()
	if f.cached != nil {
		cached := f.cached
		f.mutex.Unlock()
		return *cached
	}
	refresh := f.startRefreshLocked()
	f.mutex.Unlock()
	<-refresh.done
	return *refresh.result
}

// good: the lock lives in one small method
func (f *Feed) Current() Snapshot {
	cached, refresh := f.cachedOrRefresh()
	if cached != nil {
		return *cached
	}
	<-refresh.done
	return *refresh.result
}

func (f *Feed) cachedOrRefresh() (*Snapshot, *refreshCall) {
	f.mutex.Lock()
	defer f.mutex.Unlock()
	if f.cached != nil {
		return f.cached, nil
	}
	return nil, f.startRefreshLocked()
}
```

Manual unlocks across branches leave the mutex held after a panic and are easy to miss on one path.
