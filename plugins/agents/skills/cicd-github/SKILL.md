---
name: cicd-github
description: GitHub Actions specifics for workflows in .github/workflows and composite actions in .github/actions. MUST USE together with cicd-general before writing, editing or reviewing GitHub Actions.
---

# GitHub Actions rules

These add GitHub specifics to `cicd-general`, which also applies. Examples and background:
[example workflow](references/github-example-workflow.md),
[outputs in test-run pairs](references/github-test-run-outputs.md), [env blocks](../cicd-general/references/env-blocks.md),
[local testing](references/github-local-testing.md), [CI vs CD with GHCR](../cicd-general/references/ci-vs-cd.md#example-github--ghcr--google-cloud),
[monorepo pipelines](references/github-monorepo.md).

## Rules

- **GHA-1** The 3 ways to run are:
  1. Locally with `nektos/act`, in test-run mode
  2. On GitHub Actions using `workflow_dispatch` with `inputs.test_run`
  3. Default production run
- **GHA-2** Each job's `env:` maps `secrets.*` and `vars.*` into named env vars.
- **GHA-3** `steps:` use only variables from the closest `env:` block or the `github.*` context.
- **GHA-4** Steps read those variables only via `${{ env.* }}` in `with:` and `run:`, never `secrets.*` or `vars.*` directly.
- **GHA-5** Do not reference workflow-level `env:` from a job's `env:` block (`${{ env.GLOBAL_ENV_VAR }}`); the substitution does
  not work in `act`.
- **GHA-6** Job outputs are strings. Compare one before passing it to a `type: boolean` input of a reusable workflow
  (`${{ needs.plan.outputs.flag == 'true' }}`): GitHub rejects the call before any job starts, and actionlint cannot
  see the output's type.
- **GHA-7** A `switch` job outputs `test_run` (e.g. via the `./.github/actions/test_run` composite action). Each production job
  has a `-test-run` twin selected with `if: needs.switch.outputs.test_run != 'true'` / `== 'true'`.
- **GHA-8** Share the pair's `env:` and `steps:` with YAML anchors (`&deploy-env`/`*deploy-env`, `&deploy-steps`/`*deploy-steps`).
- **GHA-9** The test-run twin uses `environment: test-run` and reduced `permissions:` (e.g. `packages: read` on GHCR).
- **GHA-10** An anchored `env:` cannot read `needs.<job>.outputs` from the right twin: the test-run job would read the
  production job's output. Duplicate the `env:` block instead: pair each downstream job with its matching upstream
  sibling directly, copy the `env:` section, and keep the steps anchor. Details:
  [outputs in test-run pairs](references/github-test-run-outputs.md).
- **GHA-11** When a platform step cannot be pointed at a test target, such as `actions/deploy-pages`, ask the owner. A dummy twin
  that logs what production would do is an allowed exception once the owner approves it. Record it in a workflow comment
  with when to revisit it. Details: [test-run model](../cicd-general/references/test-run-model.md#when-a-step-has-no-test-destination).
- **GHA-12** Use one top-level workflow calling one `ci-<folder>.yml` per folder. Workflows cannot live in subfolders. Called
  workflows take `test_run` as an input and hold the twins.
- **GHA-13** Require one gate job in the top-level workflow, with `if: always()`, depending on every job. It fails on `failure` and
  `cancelled`, and has no twin: a skipped gate counts as passed. Do not use `paths` filters on a required workflow.
- **GHA-14** Select work with a tested planner script that selects everything for anything it cannot classify, and run everything
  before deploying.
- **GHA-15** Do not share a concurrency group between runs on the default branch: GitHub drops older pending runs in a group. In
  CD, put the group on the job that publishes.
- **GHA-16** A change to `.github/**` must pass a test run locally and on GitHub. Enforce the GitHub run with a PR-only check.
  Details and examples: [monorepo pipelines](references/github-monorepo.md).
- **GHA-17** Use composite actions (`.github/actions/`) to abstract away similar steps across workflows. Do not copy-paste steps,
  use actions instead.
- **GHA-18** Must use `$GITHUB_STEP_SUMMARY` to simplify debugging and improve visibility into what happened during the step.
- **GHA-19** Must duplicate the step summary to stdout for easier debugging with `act`. Step summary is unavailable in local runs
  with `nektos/act`.
- **GHA-20** Must use workflow commands (`::error...`, `::warning...`, `::debug...`, `::group...`, etc.) to simplify understanding
  of what happened during the step.
- **GHA-21** A step that pipes a command needs an explicit `shell: bash`. The default has no `pipefail`, so a failed API call piped
  into `jq` looks like an empty, normal result.
- **GHA-22** `gh api --paginate` writes one JSON document per page. Use `--slurp` for one array of pages, or `--jq` to filter each
  page, before parsing the result as one document.
- **GHA-23** Every workflow must have a make target in the root `Makefile` that runs it with `$(ACT) <event> -W
  .github/workflows/<file>.yml`, local secret and var files, and an event payload where needed. Targets must also work
  in dry-run mode (`ACT="act -n"`).
- **GHA-24** When you add or rename a workflow, add or rename its target and list it as a prerequisite of the test-all-workflows
  target. Nothing else catches a missing target: `act` only lints the workflows it is pointed at.
- **GHA-25** Lint all workflows with `rhysd/actionlint` in the PR checks workflow (`ci-pr-checks`).
  Examples: [local testing and linting](references/github-local-testing.md).
- **GHA-26** GHCR is the dev registry. `ghcr.io/${{ github.repository }}:${{ github.sha }}` is a production-grade artifact ready
  to be deployed.
- **GHA-27** CD pulls only artifacts under the `ghcr.io/${{ github.repository }}` prefix. It deploys by the release tag or the
  commit SHA; a test run may resolve one through a moving tag (`cicd-general`, CICD-27). Read the tag's
  commit label without pulling it (`docker buildx imagetools inspect --format '{{json .Image}}'`), then pull by commit.
- **GHA-28** CD workflows are triggered by `release` or `workflow_dispatch` events.
- **GHA-29** Non-image artifacts are packaged as OCI images in GHCR. Details:
  [CI vs CD](../cicd-general/references/ci-vs-cd.md#static-site-as-an-oci-artifact--worked-example).
- **GHA-30** In the exception, CD may start on CI's completion with `workflow_run` only when the
  platform has no release event for a dev environment (e.g. GitHub Pages).
- **GHA-31** In the exception, filter the event, `head_branch`, and `conclusion`: only successful
  builds of the default branch triggered by push.
- **GHA-32** In the exception, never trigger CD for test runs or other runs.
- **GHA-33** In the exception, record this exception in the project's ADR. The owner must approve it.
- **GHA-34** In the exception, never use polling.
- **GHA-35** GHCR has no time-based retention. Use `actions/delete-package-versions` with `min-versions-to-keep` in a scheduled
  workflow, or right after each publish, for count-based cleanup.
