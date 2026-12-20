---
name: cicd-general
description: "Platform-neutral CI/CD rules: three ways to run every pipeline, test-run mode, job-scoped env vars, CI vs CD zones, artifact identity, registry retention. Use when writing, editing or reviewing any pipeline (GitHub Actions, GitLab CI, Jenkins, etc.)."
---

# CI/CD pipeline rules

Rules for CI/CD pipelines and reusable components on any platform. Platform skills add specifics, for example
`cicd-github`. Background and examples: [CI vs CD](references/ci-vs-cd.md),
[test-run model](references/test-run-model.md), [env blocks](references/env-blocks.md).

## Rules

- **CICD-1** Must have 3 ways to run with exactly the same steps and env variables definitions:
  1. Locally with local testing tools (e.g., `nektos/act` for GitHub Actions, GitLab Runner for GitLab)
  2. Via manual trigger with `test_run` input parameter
  3. Default production run
- **CICD-2** Must define `env:` sections in job's scope that map secrets and variables from the platform into named env vars
- **CICD-3** Must use only variables from the closest `env:` block or platform context variables in `steps:` section
- **CICD-4** Must only use variables from `env:` blocks via environment variable syntax
- **CICD-5** Must not use `test_run` for branching in `steps:` sections. Steps must not know whether they're
  running in test-run mode or not.
- **CICD-6** Must use test_run mode if running locally.
- **CICD-7** Must never run automatically on every commit, except for protected branches and the default one. For PR
  checks require manual approval, do not run workflows on every push.
- **CICD-8** A step that "actually runs" in test-run mode is fine as long as its destination comes from
  environment-scoped secrets or vars. Never add step-level conditions that skip steps in test-run mode; that defeats
  exercising the same code path.
- **CICD-9** CI takes a `commit` input so any commit can be built in test-run mode.
- **CICD-10** Every CD path must run for real before merge: locally and in a test-run dispatch.
- **CICD-11** Workflows are strictly divided into CI and CD parts (devs' and ops' zones).
- **CICD-12** CI workflows run checks and build artifacts to dev registry only.
- **CICD-13** CD workflows pull the CI-built artifact from the dev registry, retag it and pull into the pre / prod registry.
- **CICD-14** CI and the dev registry are parts of devs' responsibility zone. It never touches pre/prod environments or
  registries.
- **CICD-15** CD and the pre/prod registry are parts of ops' responsibility zone. It never writes to dev registry, only reads
  from it.
- **CICD-16** CI workflows must have `ci-` prefix in the name.
- **CICD-17** CI workflows must not use a pre/production environment in any way.
- **CICD-18** CI workflows must use only dev registry, which is considered a part of the development environment.
- **CICD-19** CI workflows must not create tags or releases.
- **CICD-20** CD workflows must have `cd-` prefix in the name.
- **CICD-21** CD workflows must be triggered by a release or manual trigger events.
- **CICD-22** CD workflows must not be triggered by a push event of any kind, including tags.
- **CICD-23** CD workflows must use a pre/production environment in default mode.
- **CICD-24** CD workflows must not use a pre/production environment in test-run mode, only test-run environment.
- **CICD-25** CD workflows must only pull artifacts from the dev registry, never push to the dev registry.
- **CICD-26** CD workflows must deploy to dev, staging and production only by an identifier that is constant and tied to exactly one source
  commit: a release, the commit SHA, a git tag, or another such identifier. Never by a moving tag (`latest`, `main`,
  `dev`).
- **CICD-27** In test-run mode, CD workflows may resolve their source artifact through a moving tag, since they publish only to an ephemeral test
  destination (for example `ttl.sh`). They must log the commit the tag resolved to, so the run shows what was tested.
- **CICD-28** CD workflows must never use dev registry directly to push to pre/production environments. They must always create a copy of the
  artifact in the environment they deploy to.
- **CICD-29** CD workflows must never delete any artifact from pre/production environments.
- **CICD-30** CD workflows must never touch any source code. They only pull release-ready artifacts.
- **CICD-31** CD workflows must never rebuild from source; the dev registry is always the intermediate artifact store.
- **CICD-32** The commit SHA is the identity of every deliverable — images, static sites, bundles, anything CI publishes.
- **CICD-33** CI publishes every deliverable to the dev registry tagged with the full commit SHA.
- **CICD-34** Non-image artifacts are packaged as OCI images so they are addressable by commit.
- **CICD-35** Run-scoped CI artifacts (e.g. GitHub Actions artifacts) are not deliverables: CD cannot address them by commit.
- **CICD-36** What the owner approves is the deliverable itself: preview, dev and prod ship the same artifact, by SHA and content.
- **CICD-37** Build every preview for approval the way CI builds dev, from committed sources and released dependencies. Preview-only
  targets, local or temporary inputs and hand tweaks make a picture no pipeline can reproduce.
- **CICD-38** Record the approved artifact's content hashes. After each promotion, compare the deployed artifact with them and
  recheck the approved behaviour in a browser; the step is not done until both match.
- **CICD-39** Tests run on the deliverable, not a stand-in: a fixture build may pass while the product is absent.
- **CICD-40** A green gate that skipped the changed path proves nothing. Before merging a pipeline change, read its run on the
  change's own branch: the job ran, the new step ran, the fallback was reached. When PR checks do not select it,
  dispatch the workflow with inputs that reach it.
- **CICD-41** Rerun a failed job only for a known flaky test that has an issue, and add the failure to that issue. Read and fix
  every other failure.
- **CICD-42** A CD job is "pull by SHA → copy into the target → deploy". Nothing else.
- **CICD-43** If CD needs a lookup, a script, polling, a run ID, or a "newest?" check to find what to deploy, the artifact is not
  versioned properly. Fix the versioning, not CD.
- **CICD-44** Every version deploys when it is built. The last one wins.
- **CICD-45** Do not add ordering or freshness logic to CD.
- **CICD-46** Retention belongs to the registry, not to CD logic.
- **CICD-47** The test-run registry is ephemeral (e.g. `ttl.sh`).
- **CICD-48** The dev registry uses count-based cleanup.
- **CICD-49** Rollback means deploying an older SHA.
- **CICD-50** Production and test-run jobs must be parallel pairs with the same steps and env
  definitions. A switch job selects one job from each pair.
- **CICD-51** Test-run jobs must use reduced permissions (e.g. read-only registry access) as a second
  safety layer, in addition to resolving environment secrets and vars to non-production targets.
- **CICD-52** Query deployments and run counts by commit SHA, not by local time.

## Background

### CICD-1, CICD-5, CICD-50, CICD-51: test-run pairs

Production and test-run jobs are parallel pairs that run the **same steps and env definitions** (e.g. shared via YAML
anchors). A switch job selects which one of the pair runs.

Safety comes from the test-run environment resolving secrets and vars to non-production targets (e.g. a public no-auth
registry such as `ttl.sh`, a test-run cloud project). Reduced permissions (read-only registry access) are a second
layer.
