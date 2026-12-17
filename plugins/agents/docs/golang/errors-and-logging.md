---
summary: Examples and reasons for the Go error and log rules - the wrap pattern, own-check errors, dropped errors, log lines and protocol boundaries.
rules: ../../skills/code-golang-errors/SKILL.md
updated: 2026-12-17
---

# Go errors and logging

An error or log line is read by a person or an agent who does not have the code open. It must say where it happened
(the pointer), with what (the context) and why (the result). Two identical texts cannot be told apart in a log.

## GO-ERR-1: the called function, its parameters, then %w

```go
func A() error {
	parameter := "important input parameter"
	err := B(parameter)
	if err != nil {
		// pointer: B; context: [parameter='...']; result: %w
		return fmt.Errorf("B [parameter='%s']: %w", parameter, err)
	}
	return nil
}
```

The caller's name is already in the chain above it, so naming your own function repeats it and hides which call
failed. A method call keeps its receiver: `c.getJSONBody`, `database.Pubsub.Publish`.

## GO-ERR-3: errors from your own checks

```go
// errors.go
var ErrUnknownStop = errors.New("unknown stop")

// tracker.go
stop, found := t.stops[stopID]
if !found {
	return fmt.Errorf("%w [stopId='%s']", ErrUnknownStop, stopID)
}
```

The sentinel is the pointer, callers can test it with `errors.Is`, and the values say which input failed.

## GO-ERR-5: an error that cannot be returned

```go
// bad: the error is gone
defer func() { _ = subscription.Close() }()

// good
defer func() {
	if err := subscription.Close(); err != nil {
		log.Warn().Err(fmt.Errorf(logfmt+"subscription.Close [channel='%s']: %w", channel, err)).Send()
	}
}()
```

## GO-ERR-6: log lines

```go
func main() {
	const logfmt = "main: " // the own function, once per function
	_app, err := app.NewApp()
	if err != nil {
		log.Fatal().Str("some more context", "if needed").Err(fmt.Errorf(logfmt+"app.NewApp: %w", err)).Send()
	}
}
```

The pointer is `logfmt` plus the called function, the context is the parameters and fields, the result is the level
and the error.

## GO-ERR-8: protocol boundaries

```go
vehicles, err := h.app.Vehicles(ctx, routeID)
if err != nil {
	log.Error().Str("route", routeID).Err(fmt.Errorf(logfmt+"h.app.Vehicles [route='%s']: %w", routeID, err)).Send()
	return connect.NewError(connect.CodeUnavailable, errors.New("vehicles are unavailable"))
}
```

The log keeps the whole chain for the developer; the client gets a status it can act on and a message that names no
internal function, host or query.
