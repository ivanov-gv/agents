---
name: code-golang-structure
description: Where Go code goes and what each piece may do. Directories, layers, services, models, clients, mappers, constructors, and file and package names. Must use in all Go projects; read before adding or moving a package, file or type, and before reviewing Go code.
---

# Go structure

Project instructions win where they differ: follow them and report the conflict as a warning. Every directory and the
request flow: [project layout](../../docs/golang/project-layout.md). Examples: [structure](../../docs/golang/structure.md).

## Rules

- **GO-STR-1** `cmd/<binary>/main.go` only wires: load the config, create the app, start the server.
- **GO-STR-2** Code not shared with other repositories lives in `internal/`, shared code in `pkg/`. Every folder
  directly under `internal/` is a category (`service/`, `client/`, `model/`); packages live one level deeper.
- **GO-STR-3** `gen/` holds generated code, mockery mocks included. Never edit it by hand: change the source and
  regenerate.
- **GO-STR-4** Unit tests sit next to their source, integration tests in `test/`, deployment config in `deploy/`.
- **GO-STR-5** Layers: `server` handles transport, `app` orchestrates services, each `service` does one thing, `client`
  talks to one outside system, `config` reads environment variables into a struct. Services never call each other; the
  app coordinates them.
- **GO-STR-6** A `service/` package holds a service: a struct with unexported fields and a `New<Name>` constructor,
  working on plain models. A model with methods is not a service.
- **GO-STR-7** Models live in `internal/model/<domain>`: data and constants only, no logic in methods, no imports of
  other layers. Variants are one flat struct with a `Type` field and a data field per variant, not interfaces.
- **GO-STR-8** Structs of an outside API live in that client's `models.go` and are mapped to internal models at the
  client. Only these may use pointers and `nil` for missing values.
- **GO-STR-9** Mappers only map. They live in `mapper.go` at a layer boundary, are named `<Source>To<Target>`,
  `from<Source>` or `to<Target>`, return no error and check nothing. Validation is its own step before the mapper.
- **GO-STR-10** A constructor `New<Name>(dependencies)` returns a pointer and sets all fields or none. Optional settings
  with defaults use `With<Setting>` options. Never allocate a field and then overwrite it.
- **GO-STR-11** File and package names say what is inside: `tracker.go` holds the tracker. Every package has
  `<package>.go` with its main type; `const.go` holds constants, `errors.go` sentinel errors, `mapper.go` conversions.
- **GO-STR-12** Helpers that belong to no service go to `internal/utils/<concern>`; helpers of one domain to that
  domain's `utils`.
- **GO-STR-13** Behaviour that differs per environment (`ENVIRONMENT=PROD|PREPROD`) is chosen only in the server layer.
  Runtime configuration comes only from environment variables ([service runtime](../../docs/golang/service-runtime.md)).
- **GO-STR-14** A service in production exposes `/healthz` (liveness) and `/readyz` (readiness) as separate checks, and
  shuts down gracefully on `SIGTERM` within a timeout.
