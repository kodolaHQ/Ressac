#!/bin/bash
# The build box's runner hook (ACTIONS_RUNNER_HOOK_JOB_STARTED in the runner's .env, README « Build machine »): the box
# keeps the engine, toolchains and caches that go into signed releases, so it runs only the release workflow from main,
# started by hand. Any other job (another workflow, a branch, a pull request) fails before its first step.
want=kodolaHQ/Ressac/.github/workflows/release.yml@refs/heads/main
if [[ ${GITHUB_WORKFLOW_REF:-} != "$want" || ${GITHUB_EVENT_NAME:-} != workflow_dispatch ]]; then
  echo "runner-job-started: this machine runs only $want started by hand (workflow_dispatch), not ${GITHUB_WORKFLOW_REF:-?} (${GITHUB_EVENT_NAME:-?})" >&2
  exit 1
fi
