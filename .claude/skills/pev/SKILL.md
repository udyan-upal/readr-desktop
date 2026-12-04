---
name: pev
description: Plan -> execute -> verify pipeline. Opus 5.5 plans (planner agent), opencode with DeepSeek V4.1 Flash executes, Opus 5.5 verifies (verifier agent). Use when the user types /pev <task> or asks to run a task through the plan/execute/verify pipeline.
argument-hint: <task description>
disable-model-invocation: true
---

# /pev: plan with Opus, execute with opencode, verify with Opus

Task: $ARGUMENTS

You are the orchestrator. Do not write source code yourself. Keep the plan, the opencode log and
the review out of your own context: pass paths between steps, not contents.

## 0. Setup

- Pick a kebab-case slug from the task (max 5 words). Paths:
  - plan: `.claude/plans/<slug>.md`
  - report: `.claude/plans/<slug>.verify.md`
- Note `git status --short`. If the tree is dirty, tell the user which files are dirty and ask
  whether to continue, because the verifier will see those changes too.

## 1. Plan (Opus 5.5)

Launch the `planner` agent with the full task text and the plan path. If it returns open
questions instead of a plan, ask the user and re-run the planner with the answers.

Show the user the plan path and the planner's summary. Ask: "Approve the plan, or edit it first?"
Wait for approval. The user may edit the plan file directly.

## 2. Execute (opencode + DeepSeek V4.1 Flash)

Run with the Bash tool, `run_in_background: true` (opencode can run longer than 10 minutes):

```bash
.claude/scripts/opencode-exec.sh .claude/plans/<slug>.md
```

Wait for the completion notification. Do not poll. Note the log path and exit code it printed.
A non-zero exit still goes to verification, unless no files changed: then report the failure and
the log path, and stop.

## 3. Verify (Opus 5.5)

Launch the `verifier` agent with the plan path, the report path, and the log path.

- Verdict PASS: go to step 4.
- Verdict FAIL: run the fix round, at most 2 times in total:

  ```bash
  .claude/scripts/opencode-exec.sh .claude/plans/<slug>.md .claude/plans/<slug>.verify.md
  ```

  (background again), then re-run the verifier. After 2 failed fix rounds, stop and hand over to
  the user with the report path.

## 4. Report

Tell the user, briefly:

- Verdict and number of rounds.
- Files changed (`git status --short`).
- Plan, report and log paths.
- Anything the verifier flagged as non-blocking.

Never commit, push or open a pull request. Leave the changes in the working tree (AGENTS.md).
