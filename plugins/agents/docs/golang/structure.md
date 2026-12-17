---
summary: Examples and reasons for the Go structure rules - services, models, outside-API structs, mappers and constructors.
rules: ../../skills/code-golang-structure/SKILL.md
updated: 2026-12-17
---

# Go structure

The directories and the request flow are in [project layout](project-layout.md). This page shows what each piece may
contain.

## GO-STR-6: a service is a struct with a constructor

```go
func NewPathFinder(timetable model.Timetable) *PathFinder {
	return &PathFinder{timetable: timetable}
}

type PathFinder struct {
	timetable model.Timetable // unexported fields
}
```

A service without state is still a struct (`type BlackListService struct{}`). A package called `service/` that holds
a model with methods is not a service: the logic moves into a service and the model keeps only data.

## GO-STR-7: models are data

```go
type Callback struct {
	Type             Type
	UpdateData       UpdateData       // set when Type == UpdateType
	ReverseRouteData ReverseRouteData // set when Type == ReverseRouteType
}
```

Consumers switch on `Type` and read the matching field.

## GO-STR-9: mappers only map

```go
// bad: the mapper validates and can fail
func fromVehicle(v client.Vehicle) (model.Vehicle, error) {
	if v.Id == "" {
		return model.Vehicle{}, ErrEmptyId
	}
	return model.Vehicle{Id: v.Id}, nil
}

// good: validation is its own step, the mapper cannot fail
if err := validateVehicle(v); err != nil {
	return fmt.Errorf("validateVehicle [id='%s']: %w", v.Id, err)
}
vehicle := fromVehicle(v)
```

## GO-STR-10: constructors set everything once

```go
// bad: half the fields are set after the constructor, and the map is allocated twice
tracker := NewTracker()
tracker.window = 5 * time.Minute
tracker.positions = make(map[VehicleId]Position)

// good: defaults in the constructor, changes through options
func NewTracker(options ...Option) *Tracker {
	tracker := &Tracker{window: defaultWindow, positions: make(map[VehicleId]Position)}
	for _, option := range options {
		option(tracker)
	}
	return tracker
}

func WithWindow(window time.Duration) Option {
	return func(tracker *Tracker) { tracker.window = window }
}
```
