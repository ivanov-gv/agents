---
name: code-golang-structure
description: Where Go code goes and what each piece may do. The base layout and how to extend it, business logic kept apart from outside connectors, services, models, clients, producers and consumers, mappers, constructors, and file and package names. Must use in all Go projects; read before adding or moving a package, file or type, and before reviewing Go code.
---

# Go structure

Project instructions win where they differ: follow them and report the conflict as a warning. The layout below is a
base, not a list of every allowed layer (GO-STR-18). Every directory and the request flow:
[project layout](references/project-layout.md). Examples: [structure](references/structure.md).

## Rules

- **GO-STR-1** `cmd/<binary>/main.go` only wires: load the config, create the app, start the server.
- **GO-STR-2** Code not shared with other repositories lives in `internal/`, shared code in `pkg/`. Every folder
  directly under `internal/` is a category (`service/`, `client/`, `model/`); packages live one level deeper. `app/`
  and `config/` are the exceptions: a package each, or one package per app (`internal/app/<name>`) when there are
  several.
- **GO-STR-3** `gen/` holds generated code, mockery mocks included. Never edit it by hand: change the source and
  regenerate.
- **GO-STR-4** Deployment configuration lives in `deploy/`; where tests live is in `code-golang-testing`.
- **GO-STR-5** Business logic (`app`, `service`) and outside connectors (anything that talks outside the process: a
  `server`, a `client`, a producer, a consumer, a `store` or `repository`) never mix: no business logic in a
  connector, and no connector code or outside types in business logic. `config` reads environment variables into a
  struct. Services never call each other; the app coordinates them.
- **GO-STR-6** A `service/` package holds a service: a struct with unexported fields and a `New<Name>` constructor,
  working on plain models. A model with methods is not a service.
- **GO-STR-7** Models live in `internal/model/<domain>`: data and constants only, no logic in methods, no imports of
  other layers. Variants are one flat struct with a `Type` field and a data field per variant, not interfaces.
- **GO-STR-8** Structs of an outside API or storage live in that connector's `models.go` and are mapped to internal
  models there. Only these may use pointers and `nil` for missing values.
- **GO-STR-9** Mappers only map. They live in `mapper.go` at a layer boundary, are named `<Source>To<Target>`,
  `from<Source>` or `to<Target>`, return no error and check nothing. Validation is its own step before the mapper.
- **GO-STR-10** A constructor `New<Name>(dependencies)` returns a pointer and sets all fields or none. Optional settings
  with defaults use `With<Setting>` options. Never allocate a field and then overwrite it.
- **GO-STR-11** File and package names say what is inside: `tracker.go` holds the tracker. Every package has
  `<package>.go` with its main type; `const.go` holds constants, `errors.go` sentinel errors, `mapper.go` conversions.
- **GO-STR-12** Helpers that belong to no service go to `internal/utils/<concern>`; helpers of one domain to that
  domain's `utils`.
- **GO-STR-13** Behaviour that differs per environment (`ENVIRONMENT=PROD|PREPROD`) is chosen only in the server layer.
  Runtime configuration comes only from environment variables ([service runtime](../code-golang-docker/references/service-runtime.md)).
- **GO-STR-14** A service in production exposes `/healthz` (liveness) and `/readyz` (readiness) as separate checks, and
  shuts down gracefully on `SIGTERM` within a timeout.
- **GO-STR-15** Business logic reaches each connector through an interface it declares (GO-CONV-8), so tests replace
  the connector with a mock or a fake. Whether the app or a service calls the connector is free.
- **GO-STR-16** One client package per outside system, as the library for talking to it (`client/kafka`). Producers and
  consumers are separate packages built on that client, one concern each.
- **GO-STR-17** Every service has at least `cmd/<binary>/main.go`, `internal/config`, `internal/app`, the checks and
  shutdown of GO-STR-14, unit tests next to the code and integration tests in `test/` (GO-TEST-3, GO-TEST-6), and
  `deploy/`. None of them is left out, also in a sketch or a plan.
- **GO-STR-18** Extend the base layout when a case needs it, and say why in the project's docs. Examples: `api/` for
  `.proto` or OpenAPI sources (the generated code goes to `gen/`), `migrations/` for database migrations, `store/` or
  `repository/` for database access behind an interface, a websocket package that both serves and stores messages.
