---
name: code-general-testing
description: Guidelines for writing tests. Read before any task related to testing, like editing, writing, updating, reviewing, etc.
---

# Testing

Project instructions win where they differ: follow them and report the conflict as a warning.

## Rules

- **TEST-1** Tests cover the functionality being changed: happy paths, unhappy paths and edge cases, one test function
  per functionality, each case runnable on its own.
- **TEST-2** A failing test names what broke and why. No false positives, no false negatives.
- **TEST-3** Tests run with the same command locally, in a container and in CI.
- **TEST-4** Tests leave nothing behind: no processes, temporary files, containers, images or caches.
- **TEST-5** A project has unit, integration and end-to-end tests.
- **TEST-6** A unit test checks one unit in isolation, with mocks or fakes for its dependencies, and never touches the
  network, the filesystem or a real database.
- **TEST-7** An integration test uses real instances of its dependencies rather than mocks, which hide real failures.
  The code under test stays reachable by a debugger with breakpoints.
- **TEST-8** End-to-end tests start from an outside entry point and cover only the critical user paths; they are slow
  and brittle.
- **TEST-9** Reproduce a bug on real input before fixing it: a recording of the real events, the reporter's device or
  data, and the library's defaults for comparison. A test built from your own guess of the cause only confirms the guess.
- **TEST-10** Browser tests wait for an observable condition; never use fixed sleeps such as `waitForTimeout`.

## Workflow

1. **Identify** the functionality to test.
2. **Describe** the cases: happy paths, unhappy paths, edge cases.
3. **Prepare** test data and fixtures, if needed.
4. **Write** the tests.
5. **Run** them locally, in a container and in CI.
6. **Review** the results: every failure must be easy to find and explain.
7. **Clean up** everything the tests created.
