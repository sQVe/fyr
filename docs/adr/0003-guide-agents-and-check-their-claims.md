# ADR 0003: Guide agents, and check their claims

**Date**: 2026-12-02\
**Status**: Accepted\
**Related**: [ADR 0002 (A harness-neutral CLI with skills)](./0002-a-harness-neutral-cli-with-skills.md),
[ADR 0008 (Run focused checks locally and leave the suite to CI)](./0008-focused-checks-locally-suite-in-ci.md)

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
receives work checks the claims made about it: it reruns the checks, and reads saved evidence for
reviews and PRs.

### Guidance

fyr adds no guard that refuses an agent's command or report. Skills say what to do and what evidence
to keep. Destructive commands stay blocked by an existing safety package, which fyr installs for
every harness it packages, Pi included.

Where a harness supports hooks, fyr may add advisory nudges, such as a reminder to run a review
before a PR. A nudge never refuses anything. Skills alone get skipped, and other workflow packages
found that a nudge is what made agents run their reviews.

### Checks on the receiving side

- **Checks:** the receiving agent reruns the focused checks on the tree it got back, as ADR 0008
  describes, instead of trusting the message. They take seconds, so a rerun costs about what a saved
  record would save.
- **Reviews:** a review saves a report named after the full commit IDs of its range. The `review`
  and `pr` skills read those names to judge whether a review still matches the code and whether the
  reviews together cover the whole PR range.
- **Publishing:** after a PR is published, fyr reads it back and compares it with what was intended.

### Records

- **Where:** in a `fyr` folder inside the repository's shared git directory, so every worktree of a
  clone sees the same records and none are committed. A PR carries a short receipt copied from them,
  but the receipt is never the store, because anyone can edit a PR body.
- **Acceptance:** a slice branch identifies a ticket or a reference in an agreed plan saved under
  `fyr/slices/`. The current source determines acceptance, so deleting a criterion there removes it
  from later audits. Contributions can span PRs. A partial PR needs an observable result agreed by
  the owner or recorded in the agreed source. Commit messages describe that split but cannot
  authorize it. The closing PR needs evidence for every criterion. A branch identifies work without
  claiming it across clones, so scheduled selection ends before implementation.
- **Review records:** each review round of a range leaves a JSON record beside its Markdown report,
  which fyr writes and checks with `fyr review record`. `triage` adds its verdicts with
  `fyr review verdicts`. A record holds only what the merge check of `fyr pr merge` reads: the range
  the round read, the round before it, whether the report is complete, whether the round read only
  committed history that plain git reads the same way, whether the review kept its independence, the
  IDs of its findings and their latest verdicts. fyr refuses to record a round unless the checkout
  is at its head with no change or the report is named `-dirty`, and refuses to continue a chain
  from a record that is not clean, because the merge check ends a chain there. It holds no ratings,
  because the merge check reads none. A merge with nobody watching needs a check that reads facts,
  and real reports drift from their template, so parsing the Markdown would fail. fyr checks a
  record when it is written, so a mistake shows in the round that made it. The coverage rules and
  the round budget stay prose in the `pr` and `review` skills.

Workers still finish and report freely, failures included. fyr tells the receiver which claims the
evidence supports.

## Consequences

### Positive

- No agent is blocked mid-task by a guard it must route around.
- A false "done" is caught by whoever relies on it, in every harness.
- Checking a check claim needs no store and no CLI, only the commands the repository already has.

### Negative

- The check happens after the work, so a worker can waste a run before anyone notices.
- The receiving agent must remember to rerun the checks. Skills, rules and nudges carry that step,
  but nothing forces it or records whether it ran.
- Reruns and records catch honest mistakes, not forgery. CI stays the hard gate.
- Nothing forces an agent to make the review record calls. A skipped call makes the merge check
  refuse, so an unattended run stops safely but blocked.

## Alternatives considered

### Port Tau's guards as harness hooks

Rebuild the commit, report and question guards as hooks. Rejected because hooks exist only in some
harnesses, and the guards' cost already outweighed what they caught.

### Keep records in the PR body

Store evidence only in the PR, as gstack does. Rejected because the receiver needs answers before a
PR exists, and any agent can edit the body.

### Saved check records

Run each check through `fyr check` on a copy of the tree, save the result by tree, and let the
receiver look it up. Rejected because the whole suite runs in CI, so the local checks take seconds
and a rerun costs about what a lookup saves. A copy also needs a fresh install and loses the build
and test caches of a large repository.

### Trust the worker's message

Accept a delegate's report as it is. Rejected because about one in twenty recent worker sessions
reported without a passing check for its tree.

### Review coverage in code

Add fyr commands that count review rounds and decide coverage, so the skills stop judging it from
report names. Rejected because no observed failure needed it: the known gaps were rated low harm,
report names hold full commit IDs, and the review helpers change no code. The commands would add
rewrites of four skills and more calls that agents must remember each round. Revisit when a PR
publishes on a review that no longer matched its code, or a wrong coverage call lets unreviewed code
into a PR.

### Parse the Markdown report

Let the merge check read the range, findings and verdicts from the report itself, with no record.
Rejected because real reports drift from the template, such as a Triage table in place of a list, so
a parser would fail on them, and fyr would find a bad report only at merge time.

### Record each test run

Wrap the test runner in a `fyr test` command that records every run, so a receiver can see a failing
run before the passing one, as Tau's test tool did. Rejected because agents must route every run
through fyr, fyr must parse each runner's output, and a skipped step leaves no record. It shows
whether an agent followed the steps, not whether the tests test the change.
