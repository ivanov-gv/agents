---
name: code-golang-errors
description: Go error and log texts. Wrap with the called function and its parameters, keep every error, and decide what to log and what to return at an HTTP or gRPC boundary. Must use in all Go projects; read before writing, editing or reviewing any Go code.
---

# Go errors and logging

Project instructions win where they differ: follow them and report the conflict as a warning. Every error and log line
has a pointer (the called function), context (its parameters) and a result (the cause). Examples and reasons:
[errors and logging](../../docs/golang/errors-and-logging.md).

## Rules

- **GO-ERR-1** Wrap an error with the **called** function, its parameters in `[]`, then `%w`:
  `fmt.Errorf("c.getJSONBody [url='%s']: %w", url, err)`. Never your own function's name
  (`fmt.Errorf("fetchVehicles: %w", err)`), never a bare `return err` from a call, never `fmt.Errorf("open %s: %w")`
  without the function.
- **GO-ERR-2** Two error texts in one function never match. A function called twice in one scope gets the parameter
  that tells the calls apart: `"os.ReadFile [path='%s']"` for both reads, not `"read failed"` twice.
- **GO-ERR-3** An error your own check finds, where no call failed, wraps a sentinel from `errors.go` with the values
  that failed: `fmt.Errorf("%w [stopId='%s']", ErrUnknownStop, stopID)`, not `errors.New("invalid input")`.
- **GO-ERR-4** Keep the cause as a chain: wrap with `%w`, never `%v` or `%s` of an error, and never
  `errors.New(err.Error())`. `errors.Is` and `errors.As` must still find the cause.
- **GO-ERR-5** Never drop an error: no `_ = subscription.Close()`, no unchecked call. Return it; where the function
  cannot return it (a deferred `Close`, a goroutine), log it as in GO-ERR-6.
- **GO-ERR-6** A log line names its own function with a `logfmt` constant, then the called function, its parameters
  and the error: `log.Error().Err(fmt.Errorf(logfmt+"database.Pubsub.Publish [channel='%s']: %w", channel, err)).Send()`,
  not `log.Printf("publish failed: %v", err)`. Extra context goes into fields: `.Str("route", route)`.
- **GO-ERR-7** Log with `github.com/rs/zerolog/log` unless the project uses another logger.
- **GO-ERR-8** At a protocol boundary (an HTTP or gRPC handler, a message consumer), log the whole error with the
  request's context, and send the client a status and a safe message. Never send `err.Error()` to the client: it leaks
  internals and turns the cause into text.
