# ADR 0005: PRs that show their evidence

**Date**: 2026-12-02\
**Status**: Accepted\
**Related**: [ADR 0003 (Guide agents, and check their claims)](./0003-guide-agents-and-check-their-claims.md),
[ADR 0004 (Approvals in the chat, choices in the Inbox)](./0004-approvals-in-the-chat-choices-in-the-inbox.md)

## Context

The owner reviews PRs that agents wrote, often away from the code. A PR must let them judge the
change, its main risk and what is still unchecked, without rerunning anything. Agents cannot watch a
video or hear audio, so a recording proves nothing to the agent that receives it unless it comes
from a run that checked its own steps. PRs at work hold company material, so where media and spoken
text go matters.

## Decision

A PR body stands on its own, and every piece of evidence in it names the commit it ran on.

### The body

The body leads with what changes for whom and why, then says where to start reading, then gives the
evidence, then lists what failed, was skipped, is stale or was never tested. Evidence names the head
commit, the command or scenario, and what was observed. When the head moves, earlier evidence is out
of date until it runs again.

### Demos

The proof fits the change. A bug shows its reproduction failing before the fix and passing after. A
screen change shows before and after screenshots of the same state. An interaction gets one short,
silent recording from a scripted run that asserts each step and saves a frame at each one, so an
agent checks the assertions and frames while the owner watches the clip. For a CLI or library, the
command and its output are the demo.

A recording gets a voice-over only when the owner asks for it on that PR. Subtitles come from the
script. For work repositories the voice is made on the owner's machine, so the text never leaves it.

### Media

Small, cleaned screenshots and clips are uploaded into the PR, where the host keeps them private to
the repository. Long logs and traces stay as files from the CI run, linked from the body. Nothing is
committed to the branch only to show it in the PR.

### What fyr owns

Skills describe how to capture and present evidence. fyr's code checks only what it already records:
the check, reviews and the published PR. A demo becomes a fyr record only if the trial shows stale
or mismatched demos are a real problem.

## Consequences

### Positive

- The owner can review from the PR alone, and sees what was not verified.
- A receiving agent can check a demo through its assertions, not by trusting the clip.
- Company text and media stay on the owner's machine or inside the repository's access.

### Negative

- Scripted recordings take more work than a screen capture.
- Uploads mean the approved preview cannot show final links, so read-back must check them.
- CI files need a sign-in and expire.

## Alternatives considered

### Narrate every recording

Add a voice-over to each demo. Rejected because nobody has shown that narration speeds up review,
and it costs writing and timing on every change.

### Media committed to the branch

Store screenshots and clips in the repository. Rejected because one-off binaries bloat the branch
and its history.

### Links to CI runs only

Upload nothing and link the run. Rejected because the owner then has to sign in and download to see
a screenshot that could show inline.
