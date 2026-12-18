---
name: code-golang-docker
description: "Build a Golang app into a Docker image: static binaries, ldflags, multi-stage builds, runtime configuration. Use when writing or reviewing Dockerfiles or deployment config for Go projects."
---

# Go in Docker

Project instructions win where they differ: follow them and report the conflict as a warning. Details (Dockerfile
stages, the `.env` workflow, `ENVIRONMENT` values): [service runtime](../code-golang-structure/references/service-runtime.md). Health
checks and graceful shutdown are code rules in `code-golang-structure`.

## Rules

- **GO-DOCKER-1** Build a static binary: `CGO_ENABLED=0`, an explicit `GOOS=linux GOARCH=amd64`, `-ldflags="-s -w"` and
  `-trimpath`.
- **GO-DOCKER-2** Inject the version at build time with `-X` ldflags from `git describe` and `git rev-parse`.
- **GO-DOCKER-3** The Dockerfile and other deployment configuration live in `deploy/`.
- **GO-DOCKER-4** Use a multi-stage build: build in `golang:alpine` with CA certificates installed there, then copy only
  the binary and the CA certificates into the runtime image.
- **GO-DOCKER-5** The runtime image is the smallest possible (`scratch` or `distroless`): no shell, no package manager,
  and as few runtime dependencies as possible.
- **GO-DOCKER-6** No configuration baked into the image: environment variables or mounted files only.
- **GO-DOCKER-7** Set `GOMEMLIMIT` to about 85% of the container's memory limit.
- **GO-DOCKER-8** Secrets come from the cloud provider's secret manager, never from `.env.example`, the image or code.
