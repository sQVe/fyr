# ADR 0003: Guide agents, and check their claims

**Date**: 2026-12-02\
**Status**: Accepted\
**Related**: [ADR 0002 (A harness-neutral CLI with skills)](./0002-a-harness-neutral-cli-with-skills.md)

## Context

Tau enforced its workflow with guards that refused commands and reports. Over 90 days the guards
cost more than they caught. The commit guard fired hundreds of times and kept rising, the commit
tool was a top source of errors and complaints, and the question gate asked thousands of times to
decide a few dozen. The owner had already decided that Tau should guide rather than enforce.

One refusal was different. Tau refused an editing worker's report when no passing full check existed
for the worker's tree, and that happened in about one in twenty recent worker sessions. Under T3 a
delegating agent receives only the worker's final message, so without that check a false "done" goes
unnoticed.

## Decision

fyr guides agents with skills and a few always-on rules, as ADR 0002 describes, and the agent that
receives work checks the claims made about it against saved evidence.

### Guidance

fyr adds no guard that refuses an agent's command or report. Skills say what to do and what evidence
to keep. Destructive commands stay blocked by an existing safety package, which fyr installs for
every harness it packages, Pi included.

Where a harness supports hooks, fyr may add advisory nudges, such as a note that no check record
exists for the current tree. A nudge never refuses anything. Skills alone get skipped, and other
workflow packages found that a nudge is what made agents run their reviews.

### Checks on the receiving side

- **The full check:** each run is saved as a record of the exact tree and command. `fyr check`
  reuses a passing record when nothing has changed, and a newer failure beats an older pass. The
  receiving agent asks fyr what passed on the tree it got back, instead of trusting the message.
- **Tests:** fyr runs the branch's new and changed tests against the source at the merge base. fyr
  reports a test that passes there as one that cannot tell the two trees apart. That is a gap for a
  change in behavior, and the expected result for a refactor's characterization or equivalence test,
  so the report states the fact and the receiving agent judges it. A test that fails there only
  because the code it imports does not exist yet counts as a test of new code. fyr checks the tests
  that resulted, not whether the agent saw them fail first, so it needs nothing from the agent.
- **Reviews:** a review records the tree it saw. fyr tells whether that review still matches the
  code, and whether the reviews together cover the whole PR range.
- **Publishing:** after a PR is published, fyr reads it back and compares it with what was intended,
  and with the trees the check and review saw.

### Records

- **Where:** in a `fyr` folder inside the repository's shared git directory, so every worktree of a
  clone sees the same records and none are committed. A PR carries a short receipt copied from them,
  but the receipt is never the store, because anyone can edit a PR body.
- **Check identity:** the tree of the working state, including unstaged and untracked files that git
  does not ignore, plus the check command, the setup command and the merge base with the base
  branch. A push to the base alone keeps a record valid, and a rebase ends it.
- **Where the check runs:** on a copy of that tree in a throwaway worktree outside any checkout,
  with dependencies installed by the setup command. Delegates can share one checkout, and Node would
  find the live checkout's `node_modules` from a copy inside it.
- **The check command:** read from the branch, as CI does. Reading it from the base cannot stop a
  weakened check, because the script, its configs and the tests all come from the branch. Instead
  fyr reports what the branch changed about its check since the merge base: changed check files,
  deleted test files, and added lines that skip or silence a check. It refuses nothing.
- **Reviews after a rebase:** a review whose patch is unchanged, found by `git patch-id`, is
  reported as carried over, not as fresh. The receiver decides whether that is enough.
- **Lookups:** fyr logs every query about a tree, and PR read-back reports whether anyone asked
  about the published head before publishing. That measures whether receivers check at all.

Workers still finish and report freely, failures included. fyr tells the receiver which claims the
evidence supports.

## Consequences

### Positive

- No agent is blocked mid-task by a guard it must route around.
- A false "done" is caught by whoever relies on it, in every harness.
- Passing checks are reused across worktrees instead of rerun.

### Negative

- The check happens after the work, so a worker can waste a run before anyone notices.
- The receiving agent must remember to ask. Skills, role briefs and nudges carry that step, but
  nothing forces it. The lookup log shows how often it is skipped.
- Records catch honest mistakes, not forgery, and files git ignores are outside a check's identity.
  CI stays the hard gate.

## Alternatives considered

### Port Tau's guards as harness hooks

Rebuild the commit, report and question guards as hooks. Rejected because hooks exist only in some
harnesses, and the guards' cost already outweighed what they caught.

### Keep records in the PR body

Store evidence only in the PR, as gstack does. Rejected because the receiver needs answers before a
PR exists, and any agent can edit the body.

### Run the base branch's check

Read the check command from the base branch, or copy the base's check files over the branch.
Rejected because the command still runs the branch's script, configs and tests. Copying the base's
files breaks branches that change dependencies or configs on purpose, and disagrees with CI, which
runs the branch's own check.

### Trust the worker's message

Accept a delegate's report as it is. Rejected because about one in twenty recent worker sessions
reported without a passing check for its tree.

### Record each test run

Wrap the test runner in a `fyr test` command that records every run, so a receiver can see a failing
run before the passing one, as Tau's test tool did. Rejected because agents must route every run
through fyr, fyr must parse each runner's output, and a skipped step leaves no record. It shows
whether an agent followed the steps, not whether the tests test the change.
