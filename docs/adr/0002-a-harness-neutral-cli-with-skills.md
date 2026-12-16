# ADR 0002: A harness-neutral CLI with skills

**Date**: 2026-12-02\
**Status**: Accepted\
**Related**: [ADR 0003 (Guide agents, and check their claims)](./0003-guide-agents-and-check-their-claims.md)

## Context

fyr replaces Tau, a set of Pi extensions that ran a lead, an architect and workers in terminal
panes. Most of Tau's code ran that orchestration: worker launch, handover, deadlines, dialogs and
pane management. That part also drew the owner's sharpest complaints. The owner now runs agents in
T3 Code, which provides threads, worktrees, delegation across Claude, Codex and Pi, and PR tools.
Agents ask the owner their questions in the thread where the work runs.

fyr must work under every harness the owner uses: Claude Code, Codex and Pi today, Antigravity soon,
and possibly Rex later, which offers none of T3's orchestration. A study of Tau's 90-day history
showed that its lasting value was in workflow knowledge and in a few checks, not in orchestration.
The workflow knowledge covers reviews, PRs, tickets and TDD. The checks are review coverage and the
read-back of what was published.

## Decision

fyr is one TypeScript package: a CLI, plus skills, short rules and a short brief per role that carry
the workflow. Each harness gets a thin package that installs them.

### What is code

A skill owns judgment about meaning: whether a finding holds, whether two failures share a cause,
how to resolve a conflict, what to say, when to ask the owner and which skill runs next. The CLI
owns what two agents with the same inputs must answer the same way: complete reads, verdicts that a
fixed rule derives, the conditions of every write that skips approval, previews with a digest,
replay and locks. Neither owns orchestration, as "What fyr does not do" says. Text asks, and code
refuses: fyr code refuses only fyr's own writes
([ADR 0003](./0003-guide-agents-and-check-their-claims.md)).

Build a command when any of these holds. Cases 1 to 3 do not wait for a second failure:

1. A write goes out without approval, and a condition must hold before it, such as the live state of
   its target.
2. A step needs several commands, a condition, a loop, a retry or paging.
3. Prose derives a verdict from command output by a fixed rule. The command prints the verdict.
4. Two skills repeat the same mechanic.

Build none when the step is judgment, when one `gh`, `git`, `linear` or `gh stack` call does it with
no condition to check first, when the command adds calls without removing prose, or when it needs a
new store with no observed failure, as in ADR 0003's "Saved check records".

By that test, code holds:

- PR status for the ready gate;
- the read of the feedback on a PR: its threads, review summaries and failing checks;
- PR feedback publish: a plan of writes to a PR, checked against the live PR before any write, and
  sent in a fixed order that a second run can resume;
- PR publish: the push, the create or edit and the draft change of a branch's pull request, checked
  and resumed the same way, and covered by a grant when the run holds one;
- the PRs a task covers, with their stack;
- the parent of a stacked PR, the stops before it joins the parent's stack, and the link command;
- PR wait, which reports what changes on a pull request;
- the restack of the layers above a pull request;
- the grant of the owner for one task on one branch;
- review records: the range each review round read and the triage verdicts of its findings, for the
  merge check;
- the merge of a pull request, under a `full-send` grant and only for a head that the review records
  cover.

### Kinds of command

One `fyr` binary groups its commands by resource, such as `fyr pr`, `fyr grant` and `fyr install`.
Domain code lives in `src/core`, and parsing and output in `src/cli`. Each `fyr pr` command but
`pr merge` is one of five kinds:

| Kind    | Contract                                                                                                                                                                                       | Commands                                           |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Read    | `--json`, one document, paged to the end, facts plus verdicts. A verdict whose read cannot finish fails closed                                                                                 | `pr feedback`                                      |
| Verdict | A verdict on stdout, exit 0 for yes and 1 for no                                                                                                                                               | `pr status`, `pr rebased`, `pr parent`, `pr stack` |
| Publish | The engine in `src/core/publish/` runs it. A plan names its read and digest. `--dry-run` previews the writes. A matching digest lets publish run preflight and send under a lock, with replay. | `pr publish`, `pr feedback publish`                |
| Restack | Rewrites only local branches, one report line per branch, and never pushes                                                                                                                     | `pr restack`                                       |
| Wait    | Blocks until its condition holds or the pull request needs the agent, exit 3 on timeout                                                                                                        | `pr wait`                                          |

`install`, `grant`, `review` and `pr merge` set their own contracts in their sections below. Each
publish command shares one engine: plan, digest, preflight, ordered writes, replay and lock.

The exit code says who acts next. A command that ends with a result tag prints it as the last stdout
line, or as `result` in its `--json` document, and the tag names the exact action.

| Exit | Who acts next                                                                         |
| ---- | ------------------------------------------------------------------------------------- |
| 0    | The agent goes on: the verdict holds, the step is done, or a preview is ready to send |
| 1    | The agent, by the output or the tag                                                   |
| 2    | The agent fixes the call, or the command could not run                                |
| 3    | The agent: the wait timed out                                                         |
| 4    | The owner: a tool or a GitHub feature the command needs is missing                    |
| 5    | The owner: the outcome of a write is unknown                                          |

`pr parent`, `grant` and `review` use exit 4. The other `pr` commands report a missing `gh` with
exit 2.

Everything else is a skill, a rule, or a short brief per role. The brief names its model size and,
where needed, the role keys it can run under, plus its tools, skills and required evidence. The lead
puts the brief's full text in the helper's prompt, so each brief carries the worker rules its role
needs.

### Model sizes

A brief names a size, `S`, `M` or `L`, and may list roles, such as `review-finder`. The huddle
member brief lists a role for each model family. A brief never names a model or an effort. The
global rule `rules/models.md` maps each role and size to a model, an effort and a fallback, so a
model change touches one file. A role row wins over a size row, and the full check fails when a
brief names a role that file does not list. A harness routes a whole skill or brief to a model, not
a paragraph inside one, so a skill does one job that one size can do reliably. A cheap job and a
judgment-heavy job go in separate skills or briefs. A brief for size `S` asks for a closed answer,
such as `keep` or `delete` for each item.

- **Names:** the user's short names, such as Sol or Opus, mean the newest model of that name. The
  agent pins the exact ID before it starts the helper, so it never guesses.
- **Fallback:** each place that runs a model, such as a provider instance, is an account with its
  own usage. After a usage failure, the agent tries the same model on every other place that offers
  it, because a limit on one account says nothing about another. When a model cannot run anywhere,
  the agent starts the row's fallback and names it, or skips the helper when the row has none. When
  the user named the model, the agent stops instead. A switch is never silent.
- **Independence:** a review uses the `gpt-*` and `claude-*` families. Its finder runs the family
  the lead does not, and its checker the other one, so the checker is not anchored on the finder's
  model. Other families, such as `gemini-*`, join only the huddle, which gets one member per family.
- **Orchestrator:** the T3 Code text is its own rule, `rules/t3.md`, which applies only when T3's
  tools exist. It starts every helper through T3 with an exact model and effort, because a native
  helper or an empty model leaves the choice to the harness.

The CLI is how agents reach that code, because every harness, helper agent, hook and CI job can run
a command without setup in each harness, and a skill can name a command exactly. The same holds for
outside services: skills use their CLIs, such as `linear` and `gh`, rather than MCP servers, so one
sign-in on the machine serves every harness, and the reported command is the exact write. A
read-only `fyr mcp` may come later over the same functions, for status lookups only.

Stack work also needs the `gh-stack` extension, so that GitHub and the harness show a stack as one.
A PR whose base is another open PR's head joins GitHub's native stack through `gh stack link`.
`fyr pr parent` decides whether a link is needed, what would stop it, and the exact command. The
skill runs it first, again right before the push and the link, and once more to read the stack back.
A PR still lands unlinked when the link or that recheck fails, and a retry then sends only the link.
The link can change the base of any PR in the stack, so the report names it. Skills never pass
`--open`, which marks the linked PRs ready whatever status the skill picked. Skills run no other
`gh stack` command that writes. Agents merge only through `fyr pr merge` under a `full-send` grant.
It refuses a stacked PR, because `gh pr merge` cannot merge one, and only the owner runs
`gh stack merge`.

### What fyr does not do

fyr does not orchestrate. It never starts agents, manages panes or delivers messages between them.
The harness does that, and fyr's core never calls a harness's tools directly. Routing to T3 lives in
skill and brief text that a different harness can replace.

A skill's command, such as `gh`, `git`, `linear` or `fyr`, is the default route for every read and
write of an outside service, so the reported command is the exact write. A harness tool never makes
a write that the command could make. It serves only what the command cannot give: a fact only the
harness holds, such as which pull requests belong to a thread, or an action only the harness can
take, such as linking a pull request to the thread or waking it on a pull request event. The harness
rule names the tools that skills rely on for these. For an action only the harness can take that no
rule names yet, the harness's own prompt decides. A harness's prompt may also ask for its tools in
place of a command, and the harness rule settles that for the command, as it settles how helpers
start. Where a harness requires its tool anyway, a fact the skill needs that the tool does not
return counts as missing evidence.

### Packaging

Skills use the `SKILL.md` format that Claude Code, Codex, Pi and Antigravity all load. Harness-only
features, such as Claude Code path-scoped rules, are extras on top of that base, never the only
path.

### Rules

A rule is text the agent always has loaded, so it costs context in every session. Codex and Pi
cannot load a rule for some paths or tasks only. Anything that applies only to some tasks is a
skill, and rules stay few and short.

Rules for one repository go in the text of its `AGENTS.md`, which every harness loads. Harnesses do
not follow links in it, so a rule that only a linked file holds reaches an agent only when the agent
chooses to open that file. Claude Code reads `AGENTS.md` directly, so a repository adds no
`CLAUDE.md`: Claude Code loads only `CLAUDE.md` when both exist. fyr's global rules have one source
in the package, and `fyr install` writes them into each harness's global location, such as
`~/.codex/AGENTS.md`. A rule kept only in one harness's own folder never reaches the others.

The global rules live in `rules/`, one file per concern, such as writing and workflow. Where a
harness loads a folder of rule files, as Claude Code does with `~/.claude/rules` and Antigravity
with `~/.gemini/config/rules`, fyr links each file. Antigravity loads a file in that folder only
when its frontmatter says `trigger: always_on`, so every rule file starts with that frontmatter, and
the rules block leaves it out. Where it loads one file, as Codex and Pi do, fyr writes the rules
between `<!-- fyr:start -->` and `<!-- fyr:end -->` markers and leaves the owner's own text in that
file alone. A habit that applies to every task, such as how to group commits, is a rule, because
agents do not load a skill for a step they take in passing.

### Install

`fyr install` connects one fyr checkout to every harness folder that exists: each Claude Code
account, each Codex account, `~/.pi/agent` and Antigravity's `~/.gemini/config`. It links each skill
into each Claude Code account's `skills` folder and into `~/.agents/skills`, which every Codex
account and Pi share. Antigravity reads `.agents/skills` only inside a workspace, so it gets its own
links in `~/.gemini/config/skills`. Antigravity skips a linked skill inside a workspace whose target
lies outside it, but follows links in `~/.gemini/config`. T3 Code runs Antigravity with a private
profile per instance, `~/.t3/userdata/providers/antigravity/<id>`. It links the skills from
`~/.gemini/config/skills` into that profile but not the rules, so fyr links each rule file into the
profile's `config/rules`. It links each rule file into each Claude Code account's `rules` folder and
into `~/.gemini/config/rules`, and writes the rules block into `~/.pi/agent/AGENTS.md` and into the
file each Codex account loads. Codex loads `AGENTS.override.md` when that file holds more than
whitespace, else `AGENTS.md`. It also links `~/.local/bin/fyr` to the checkout's `src/cli.ts`,
whether or not a harness folder exists, because skills can name a `fyr` command only when every
harness finds it on `PATH`. The command runs only where `~/.local/bin` is on the harness's `PATH`
with no other `fyr` before it, `node` is the version `package.json` names under `engines`, which
runs TypeScript directly, and `pnpm install` has installed the checkout's packages. Without them the
command names the missing package, says to run `pnpm install` in the checkout and exits 2. The links
point at the checkout that runs the command, so the owner runs it from a checkout that stays on
`main`, and runs `pnpm install` there after each pull that changes the packages.

- **Accounts:** the owner signs in to a second account of a harness with its own folder, such as
  `~/.claude_work` through `CLAUDE_CONFIG_DIR` or `~/.codex_work` through `CODEX_HOME`. A session in
  that account loads only that folder, so a rule that misses it is absent there, including the
  fallback between accounts. The Claude Code accounts are `CLAUDE_CONFIG_DIR` when it is set, else
  `~/.claude`, plus every folder named `~/.claude` or `~/.claude_<name>`. The Codex accounts follow
  the same pattern with `CODEX_HOME` and `~/.codex`. A naming pattern needs no list that the owner
  must keep in step with their sign-ins. The folder an environment variable names counts as skipped
  when it does not exist; a folder found by name counts only when it exists.

- **External skills:** `external-skills/` holds copies of skills other projects publish, such as
  `open-code-review-delegate`, so one `fyr install` gives a new machine every skill the owner uses.
  `external-skills/README.md` names each copy's source, version and local changes. The skill checks
  do not read this folder, because fyr does not write its text.
- **Ownership:** fyr owns a link in a skills folder when its real target is inside that checkout's
  `skills/` or `external-skills/`, a link in a rules folder when its real target is inside `rules/`,
  and `~/.local/bin/fyr` when its real target is inside `src/`. A link to nothing counts as owned
  only when it holds an absolute path without `..` into those folders, the form fyr writes. It keeps
  no record of what it wrote. It removes an owned link whose skill or rule is gone, and never
  touches an entry it does not own.
- **Conflicts:** the command lists every conflict and writes nothing when an entry fyr does not own
  sits where a link must go, when a folder or file it needs is the wrong kind, a link to nothing or
  a link loop, when one folder must hold both skill and rule links, when a file has broken markers,
  or when a rule holds a marker.
- **Writes:** before the first write, the command checks that every path still holds what the plan
  saw: the same link target, or the same file at the same real path with the same text. It stops
  with nothing written otherwise. It writes an instructions file to a temporary file in a new
  private folder beside it, keeps its mode, and renames it into place, so a failed write leaves the
  owner's text whole.
- **Staleness:** the block is a copy, so it goes stale when a rule changes. `fyr install --check`
  fails while any link or block is stale, and `fyr install --dry-run` prints the plan without
  writing. `--check` also fails while a package that `package.json` pins under `dependencies` is
  missing from the checkout's `node_modules` or has another version there, because a pull can change
  a pin without a `pnpm install`.

### PR status

`fyr pr status [<pr>]` reads one pull request once and prints the facts a ready gate needs, for the
head it read. Without a number it reads the open pull request whose head is the current branch, and
exits 2 when none or several match, so it never picks one for the caller. It ignores a pull request
from a fork, because a fork can use the same branch name and that pull request is never the
caller's. Agents run it before they call a PR ready, and `fyr pr merge` merges only a head that it
calls ready. A gate that reads silence as success passes on a push that no check has seen yet, so a
check that has not reported never counts as passed.

- **Draft:** a draft is not ready. GitHub can report the merge state of a draft as `CLEAN`, so the
  command reads the draft state itself.
- **Checks:** a check is required when a ruleset or the branch protection of the base branch names
  it, or when GitHub marks it as required. When a ruleset or the branch protection also names the
  app a check must come from, only a check run from that app satisfies it. `gh` does not say which
  app set a commit status, so a status satisfies such a rule only when GitHub marks it as required.
  A rerun leaves the earlier run on the head, so per check name and app only the run with the
  highest run ID counts. The start time does not order runs, because a run that never started has
  none. A commit status has no run ID, and each status on the head counts. A check passes when it
  succeeded, was skipped or ended neutral, as GitHub counts them, and the command still prints which
  of the three it was. When every counted check was skipped or ended neutral, the `Checks` line ends
  with `, none passed`, so nobody reads the verdict as a proof that the checks ran. A required check
  with no report on the head is `missing` and does not pass. Optional checks never block readiness.
  When the command sees no required check, it prints reported checks but ignores their states for
  readiness. A head without any check report is not ready. Its line says that no required check is
  visible; that does not prove no hidden rule exists. When an `UNSTABLE` merge state accompanies a
  non-passing optional check and every required check passes, the optional status does not block
  readiness. The status output includes that optional result to explain why GitHub reported
  `UNSTABLE`.
- **Bot reviews:** a bot blocks only while it is a requested reviewer, which means its review of the
  head is pending. A bot that reviewed only an earlier head is printed as such and does not block. A
  bot such as Copilot reviews once and never reviews a fix push, so a rule that asked every bot to
  review the head would keep each PR with a fix push from ever reading ready. The review that GitHub
  makes to hold a reply of a bot is no review of that bot, unless it gives a verdict, has a summary
  or starts a thread.
- **Verdict:** the PR is ready when it is not a draft, every required check passed, no bot review is
  pending, no review thread is unresolved, no human's latest review requests changes, and GitHub
  reports the merge state `CLEAN` or `HAS_HOOKS`. It can also be ready with `UNSTABLE` when a
  non-passing optional check explains that state and every required check passed. A branch whose
  `mergeable` is `CONFLICTING` is not ready, with the reason `GitHub cannot merge the branch`,
  whatever its merge state. `BEHIND` does not block when the command sees no ruleset or branch
  protection that requires an up-to-date branch. A rule requires one only when it also names at
  least one check, as on GitHub.
- **Exit codes:** 0 when ready, 1 when not ready, and 2 for bad input, an unknown PR or a failed
  `gh` call. The command prints the message of `gh` and never reports such a failure as not ready.
- **Limits:** the command reads one page of 100 checks, reviews, review requests, threads, branch
  rules and pull requests of a branch. It exits 2 when GitHub holds more, because a partial reading
  could pass the gate. Without a number it needs the branch of the working directory, so it exits 2
  when `GH_REPO` names the repository instead. A commit status that GitHub marks as required
  satisfies every rule of its name, whichever app the rule names. The command reads the 100 newest
  comments of each thread, and it knows the review that GitHub makes to hold a reply only by them.
  So a thread with more comments can change a `Bot review` line both ways, never the verdict. A
  reply that leaves the 100 newest makes its review count as a review of the bot. The other way
  needs a review that starts a thread and also holds a reply, with no verdict and no summary. It
  counts as no review of the bot when the comment that starts the thread leaves the 100 newest and
  the reply stays.

It prints one fact per line, and a state always comes before a name. Skills and later `fyr pr`
commands read these lines, so a change to them is a change to this ADR:

```text
Head: <sha>
Draft: <yes|no>
Checks: <required|no required check visible>[, none passed]
Check: <passed|failed|pending|skipped|neutral|missing> <name>
Bot review: <this-head|earlier-head|pending> <login> | Bot reviews: none
Threads: <count> unresolved
Changes requested by: <login> | Changes requested: none
Merge state: <mergeStateStatus>
Mergeable: <mergeable>
Ready: ready | Ready: not ready: <reason>; <reason>
```

`Check`, `Bot review` and `Changes requested by` repeat, one line per item, sorted as text.

### PR feedback

`fyr pr feedback <pr> --json` reads one pull request and prints one JSON document with what the
`pr-feedback` skill judges: the pull request, its review threads, its review summaries, its
top-level comments and its failing checks. An agent that gathers these by hand can stop at a first
page or misread an author, and no test catches it. `--json` is required, so a later output for
people can become the default.

- **Repository:** the first read asks `gh` which repository it uses, in the same call that reads the
  pull request. Every later read names that repository, so one document is about one repository.
- **Paging:** the command reads every list to its end with cursors: threads, the comments of each
  thread, reviews, top-level comments and checks. A thread comes with its first 100 comments, and
  the command reads the rest by the node ID of the thread. `fyr pr status` exits 2 past one page.
  This command reads on instead, because a missed thread goes unanswered and a missed check goes
  unjudged. Only its verdicts, `ready`, `rebase` and `checks`, come from the one-page read of
  `fyr pr status`: past one page, or when the head moved since the first read, `ready` is false and
  `blockers` says why, and `mergeState` and `checks` are `null`. `rebase` is then `conflict` when
  `mergeable` is `CONFLICTING`, and `null` otherwise. A pull request that merged or closed gets
  `null` for both, because its base branch and rules may be gone. A thread deleted before its later
  comments are read is left out, because nobody can answer it.
- **Rebase:** `rebase` is `conflict` when `mergeable` is `CONFLICTING` or the merge state is
  `DIRTY`. It is `behind` when the merge state is `BEHIND` and a rule requires an up-to-date branch,
  by the rule of `fyr pr wait`, and `none` otherwise.
- **Checks:** `checks` summarizes the checks shown by `fyr pr status`. When required checks are
  visible, it summarizes only those; otherwise it summarizes all reported checks. It is `none` when
  there are no counted rows; else `failed` when one failed or was cancelled, else `pending` when one
  still runs or a required one has not reported, else `skipped` when every one was skipped or ended
  neutral, else `passed`.
- **Threads and reviews:** the document holds each thread with every comment, says whether it is
  resolved, and names the author of the last comment. It keeps resolved threads, because a reviewer
  can answer in a thread that was resolved. It holds a review only when the review is submitted and
  has a body that is not blank. Only its author sees a review that is not submitted, and GitHub
  makes a review without a body for comments in threads.
- **Author kinds:** an author is a `bot` when GitHub types it as `Bot`. Any other author gets the
  permission on the base repository from the collaborator permission endpoint: `admin`, `write`, or
  `other` for less. GitHub reports the maintain role as `write` there. The command asks once per
  login in a run. A deleted account has no login and is `other`, and so is a login that GitHub does
  not know as a user. When GitHub refuses to show the permission, as it does to an account without
  push access, the author is `unknown`, and the read goes on.
- **Failing checks:** a check fails by the rules of `fyr pr status`: a check run that ended as
  `FAILURE`, `TIMED_OUT`, `CANCELLED`, `ACTION_REQUIRED`, `STARTUP_FAILURE` or `STALE`, or a commit
  status in the state `ERROR` or `FAILURE`. One rule serves both commands. Per check name, app,
  workflow and event only the run with the highest ID counts, so a passing check of another workflow
  or event never hides a failing one. A check has the kind `actions` when it is a job of a GitHub
  Actions workflow run, and `other` otherwise.
- **Rerunnable:** an `actions` check is `rerunnable` when its job ran in attempt 1 and its run is
  still at that attempt, which is when publish starts a rerun. The command asks for the latest
  attempt once per run.
- **Logs:** for an `actions` check the command reads the log of the failed steps of the job. Each
  read of a log or of a run's jobs names the attempt, because GitHub otherwise answers for the
  latest attempt, which a rerun can change between two reads. The document holds the last 200 lines,
  a flag that says whether lines were cut, and the path of a file with the full log. A full log can
  be megabytes, and its cause can sit above the last lines. The files of one read share a new folder
  in the temporary folder of the system. When `gh` cannot serve a log, as for a job whose run still
  runs, the log has the state `unavailable` with the message of `gh`, and the command reads on. `gh`
  prints no failed steps for a cancelled or stale job, and such an empty log is `unavailable` too.
- **Base run:** for an `actions` check the command finds the latest completed run on the base branch
  of the same workflow, and in it the job of the same name. The run must come from the same event,
  except that a check of a `pull_request` or `pull_request_target` run matches a `push` run, because
  a base branch gets no run for a pull request. The document holds the conclusion of that job, and
  its failed log when it failed or was cancelled. It says `no-run` when the base branch has no such
  run, and `no-job` when the run has no job of that name. Checks of one workflow and event share one
  read of the base run, so they compare with the same run.
- **Exit codes:** 0 after a read, and 2 for bad input, an unknown PR or a failed `gh` call. The
  command prints the message of `gh`.
- **Limits:**
  - A workflow that runs on `pull_request` and not on `push` has no base run, so its checks get
    `no-run`.
  - The command reads the lists one after another, so a change between two reads can show in one
    list and not in another.
  - Two jobs of one workflow run with the same display name, such as matrix legs whose `name:`
    leaves out the matrix values, look like one job and its rerun. Only the one with the higher ID
    counts, and the base run gives the first job of that name. GitHub's list of the latest check
    runs makes the same choice.

The `pr-feedback` skill reads these keys, so a change to them is a change to this ADR. A value that
GitHub does not have is `null`. The document holds its format in `version`, which is 3. Publish
reads only that version and refuses a key that the format does not have, at every level, so it never
judges a plan against a document whose meaning it cannot tell. A document without a version, or with
another one, is bad input, and its message says to run `fyr pr feedback <pr> --json` again and write
the plan from the new document. fyr does not read documents or plans of earlier formats.

```text
version: 3
pullRequest: number, id, url, state <open|merged|closed>, isDraft, author, viewer, baseRefName,
             baseHead, headRefName, headRefOid, headRepositoryUrl, isCrossRepository, mergeable,
             mergeState, rebase <conflict|behind|none|null>,
             checks <none|failed|pending|skipped|passed|null>, body
threads[]: id, path, line, isResolved, isOutdated, lastCommentAuthor,
           comments[]: id, author, authorKind <bot|admin|write|other|unknown>, body, createdAt, lastEditedAt
reviews[]: id, author, authorKind, state, body, lastEditedAt
comments[]: id, author, body, lastEditedAt
failingChecks[]: kind <actions|other>, name, link
  actions adds: workflowId, runId, jobId, attempt, headSha, rerunnable, event, log, base
  log: state available, tail, isCut, path | state unavailable, reason
  base: state no-run | state no-job, runId, attempt, headSha, link
        | state found, runId, jobId, attempt, headSha, link, conclusion, log <log|null>
ready: true when blockers is empty
blockers[]: the reasons of `fyr pr status`'s `Ready: not ready:` line, in its order, or why no
            verdict was read
```

### PR feedback publish

`fyr pr feedback publish <plan>` takes the writes that the `pr-feedback` skill decided on as one
plan file, checks them against the live pull request and sends them. A skill that sends these writes
by hand can push over a head that moved or answer a thread twice after a failure. `--dry-run` runs
the preflight and prints the plan. `--sha256` sends a plan without drafts. The skill uses
`--approved-sha256` for a plan with replies or a top-level comment after the owner accepts its
drafts.

- **Plan:** a JSON file with the decisions of one publish. It holds no state of the pull request.
  That state comes from the read document that the plan names, so the plan and the judgment share
  one baseline. A key that the command does not know is refused, because a misspelled key would drop
  a write without a word. The three lists are required, so an empty list is written out. The plan
  holds its format in `version`, which is 2. A plan without a version, or with another one, is bad
  input, and its message says to write the plan again with version 2 and run the dry run again.

  ```text
  version: 2
  document: path <absolute>, sha256 <64 lowercase hex digits>
  push: <full commit SHA, 40 lowercase hex digits>, optional
  body: <the new body of the pull request>, optional
  reruns[]: runId, jobId
  replies[]: threadId, body
  summaryComment: <body>, optional
  resolves[]: <thread ID>
  ```

  The plan takes one rerun per run, one reply per thread and one resolve per thread. A reply and a
  summary comment need text, and an empty `body` clears the body of the pull request. No `body`,
  reply or summary comment may hold a NUL character, because gh gets each one as a process argument,
  which cannot carry it. None may hold a lone UTF-16 surrogate either, because the argument would
  carry U+FFFD in its place. A plan with `push` holds no rerun, because the push replaces the head
  that the jobs ran for. The command refuses such a plan before it reads the document. `push` must
  differ from the head in the document.

- **Targets:** each write names its target in the document: a rerun names a failing `actions` check
  by its run and its job, and a reply or a resolve names a thread. A plan that names a target the
  document does not hold is bad input, and so is a rerun of a job that ran for another head.
- **Digest:** the digest of a plan is the SHA-256 of the bytes of its file. `--dry-run` prints it
  before the result line. Both publish modes require that digest, so a plan edited after its preview
  is refused. The command compares the digest before it reads the plan further. It then compares the
  SHA-256 of the document with the one that the plan names, so the writes rest on the document that
  was judged.
- **Dry run:** `--dry-run` reads the live pull request, runs the whole preflight and prints each
  write in the order that publish sends them: the push, the body, the reruns, the replies, the
  summary comment and the resolves. It prints the `git push` arguments with the lease and says
  whether the push is a fast-forward or a force-push. It prints the body as a diff of its lines.
  When the two line counts multiply to more than 1,000,000, it prints the full removal and addition.
  It prints each reply and the summary comment, with credential redaction and control characters
  escaped except line feeds and tabs. The skill shows the exact draft text from the plan for
  approval. Each write is `planned`, or `already` when its target holds the planned state. A dry run
  takes no lock, because it writes nothing.
- **Push:** the push names the head repository and the head branch of the document, and its lease
  names the head of the document. So it reaches the branch of the pull request whatever the remotes
  of the checkout are, and GitHub refuses it when the head moved after the preflight. It passes
  `--no-follow-tags` and `--no-recurse-submodules`, so it sends one branch, no tag and no commit of
  a submodule, whatever the git config of the checkout says. git sends a push, and reads its target,
  at the URL that its `insteadOf` and `pushInsteadOf` rules make of the given one, and that URL can
  name another repository. So the command refuses a push when the git config of the checkout has
  such a rule whose value starts the URL of the head repository. An empty value starts every URL. A
  rule that only switches the protocol, such as from HTTPS to SSH, is refused too, because the
  command cannot tell that it names the same repository.
- **Lock:** one publish at a time may run for a pull request, because two would both send each
  write. The lock is the one of `fyr pr wait`: a file named by the node ID of the pull request that
  holds the process ID of its holder. It lives in its own folder, `fyr/pr-feedback` in the git
  folder that the worktrees share, so a watcher of the pull request does not block a publish. A
  taker holds a separate recovery lock while it checks again that a stale lock can be removed. The
  preflight runs after the lock is taken.
- **Preflight:** the command reads the live pull request, its threads, its top-level comments and
  its review summaries. It exits 2 when `gh` reads another pull request than the one of the
  document, by the node ID. The pull request must be open and have the head of the document or the
  pushed head. The base branch, the head branch and the head repository must match the document.
  Each target must then hold the state of the document, or the state that its planned write leaves.
  Anything else is drift, the command names each drift, and nothing is written.
  - The body is the one of the document or the planned one.
  - A thread holds the comments of the document, each with its ID, its body and its edit time. It
    may hold one more: the planned reply, by the signed-in account, as the last comment. It is
    resolved as in the document, or resolved by the plan after the planned reply.
  - A run is at the attempt of the document. It may be one attempt on when the job of the check ran
    in that attempt, which is the state after the rerun. More than one job with the check's name in
    the new attempt is drift, because job IDs can change between attempts. A plan can start a rerun
    only at attempt 1.
  - The summary comment is in place when a top-level comment that the document does not hold has the
    planned body and is by the signed-in account. A new top-level comment with the planned body from
    another account is drift. New top-level comments with other text can stay.
  - The summary comment answers the top-level comments and review summaries of the document, so each
    one must still be there with its body and its edit time. A new one can stay.
- **Writes:** after a preflight that passed, the command sends the writes in the order of the dry
  run. Before each write it reads that target again by the rules of the preflight. A write whose
  target holds the planned state is `already` and is not sent. Drift stops the run. After the
  target, the command reads the pull request, so that read stays right before the write. It must
  still be open. Before each write but the push, it must also be at the commit that the plan pushes,
  or at the head of the document when the plan pushes nothing. A resolve also needs the planned
  reply of its thread in place, so the only change to the thread is the reply of this plan. The push
  goes out with `git push`, and its target is read before with `git ls-remote` on the head
  repository, after the command checks the URL rules of the git config again. The push is `landed`
  only when the pull request shows the pushed commit. GitHub may show it seconds late, so the
  command reads the pull request up to four times, after pauses of one, two, four and eight seconds,
  and reads again after a read that fails. The push is `unknown` when no read shows its commit. The
  other writes are GitHub GraphQL mutations, apart from a rerun, which is the REST call that reruns
  one job. The command waits one second between two writes, as GitHub asks for writes to stay under
  its secondary rate limit. It reads the target after that wait, so the read stays right before the
  write.
- **Stop and replay:** the first write call that fails stops the run, a rate limit included. The
  command reads the target of that write again, and not the pull request, because a pull request
  that moved since does not undo the write. The write is `landed` when the target holds it and
  `not sent` when it does not. It is `unknown` when the target changed in another way or cannot be
  read. A push that git refuses because its lease does not hold is `not sent`. A push that landed so
  is still `unknown` when no read of the pull request shows its commit. A rerun, a reply or a
  summary comment whose call got no answer and that the target lacks is `unknown` too, because
  GitHub may still apply it, and a second run would then send it twice. The run stops, and the owner
  reads the pull request. A body, a resolve or a leased push sent twice changes nothing, so each of
  them is `not sent` then. An error that gh ends with an HTTP status from 400 to 499 is an answer. A
  GraphQL error that names no HTTP status counts as a lost answer. gh prints a refused GraphQL write
  with no HTTP status, so a reply or a summary comment that GitHub refuses is `unknown` too, because
  GitHub does not say whether an error came before or after the write. After a write whose call
  failed but that landed, the command reads the target of each later write and sends none of them.
  Each one in place is `already`, the others are `not sent`, and the run ends as published when all
  of them are in place. After any other stop, every later write is `not sent`. A second run of the
  same plan finds each landed write in place, so it sends only the writes that had not landed. This
  needs no marker in a reply: the document holds the comments of each thread, and a new comment by
  the signed-in account with the planned body is the reply.
- **Output:** one line per write, with its kind, its outcome and its target, in the order of the
  writes. A run that stopped ends with the reason. The last line of stdout is `Result: <tag>`, and
  the tag names what acts next:
  - `previewed`: a dry run whose preflight passed. Drafts go to the owner for acceptance.
  - `needs-approval`: `--sha256` was given for a plan with drafts. The gate stops before reading
    GitHub or sending writes.
  - `done`: every write landed or was in place.
  - `drift`: a target drifted, in the preflight or before a write. The pull request is read again.
  - `refused`: the plan holds a write that the publish rules forbid, and no target drifted. The plan
    is fixed.
  - `failed-call`: a call failed after the first write call, and the outcome of each write is known.
    The same plan runs once more.
  - `unknown`: a write may have landed or not. The owner reads the pull request.
  - `could-not-run`: bad arguments or input, a digest that differs, a lock that another publish
    holds, or a failed `gh` or `git` call before the first write call. A lock that publish cannot
    remove at its end also gives this tag, after the problems or write reports it printed, unless a
    write is `unknown`.

  A write that is `unknown` makes the tag `unknown`, whatever stopped the run, because a second run
  could send that write twice. Drift wins over a refusal, because a new read leads to a new plan.

- **Git reads:** each read passes `--no-replace-objects` and sets `GIT_GRAFT_FILE` to the null
  device. Replace refs and legacy grafts cannot change the history that the command reads.
- **Exit codes:** the exit code says who acts next. 0 for `previewed` and `done`: nobody, the step
  is done. 1 for `drift`, `refused`, `needs-approval` and `failed-call`: the agent, by the tag. 2
  for `could-not-run`: the agent fixes the call, or the command could not run. 5 for `unknown`: the
  owner, because the outcome of a write is unknown.
- **Limits:**
  - The rule for a rerun that is in place was not tested against a live rerun on GitHub.
  - GitHub may show a pushed head on the pull request only after the fourth read, which comes at
    least 15 seconds after the push. The push is then `unknown`, and the run stops.
  - The writes were tested against an in-memory GitHub, not the live one. A reply may join a pending
    review of the signed-in account and stay hidden, and the command does not refuse a plan then.
    The replay of a reply assumes that GitHub returns its body as sent.
  - The command does not compare the draft state with the document.
  - Only the preflight compares the base branch, so a pull request that moves to another base during
    the writes does not stop the run.
  - A bot that edits its top-level comment during a run, such as after a push, stops the run before
    the summary comment.
  - A dry run and the run after it read the pull request apart, so a change between them shows only
    in the second one.

### PR publish

`fyr pr publish <plan> [--token <token>] (--dry-run | --sha256 <digest>)` pushes a branch, creates
its pull request or edits the title and body, and changes the draft status, in that order. A skill
that sends these writes by hand can push over a branch that moved, replace a title that someone else
changed or open a second pull request after a lost answer. The plan, the digest, the dry run, the
URL rules of a push, the replay and the output follow "PR feedback publish", apart from what is
listed here.

- **Plan:** a JSON file, with every key required and no other key.

  ```text
  version: 1
  repository: <owner/name>
  parent: path <absolute>, sha256 <64 lowercase hex digits>
  branch, base: <branch>
  head: <full commit SHA>
  lease: <full commit SHA>, or null when the remote lacks the branch
  pullRequest: number, title, bodySha256, isDraft, or null when the branch has none
  title: <one line>
  body: <text>
  draft: true or false
  ```

  `lease` and `pullRequest` are what the skill read, and `title`, `body` and `draft` what it wants.
  `bodySha256` is the SHA-256 of the body as read. `parent` names a saved
  `fyr pr parent <base> --json` output. A `branch` or `base` that `git check-ref-format --branch`
  refuses or expands to another name, such as `@{-1}`, is bad input.

- **Repository:** `repository` is the one that `gh repo view` names, and the preview prints it. `gh`
  picks its repository again for every call, so `gh repo set-default` between the dry run and the
  send would open the pull request elsewhere. The preflight and each write's recheck stop with drift
  when `gh` uses another one, and a read back from another one settles nothing.
- **Parent:** the saved output must have no problem, be for the branch and the base of the plan and
  name the pull request of the plan. The command then runs the check of `fyr pr parent` with the
  saved `digest`, so a parent, stack or remote that changed since is drift.
- **Remote:** the push goes to the push URL that the check of `fyr pr parent` read, so the digest
  that it compares covers the URL. The command refuses a remote that has no push URL or more than
  one, because git would push to each of them.
- **Targets:** the pull request is the open one whose head is the branch in the repository of that
  URL. Its title, body and draft status each hold what the plan read or what the plan wants. For a
  plan without a pull request, one that opened since the read is drift, unless it is the only one
  and holds the wanted title, body, base and draft status. The remote branch is at `lease` or at
  `head`. `head` is a commit of the local repository.
- **Writes:** only what changes goes out. The push is left out when `lease` is `head`. A plan
  without a pull request sends `gh pr create`. Otherwise one GraphQL mutation sends the title and
  the body that differ from what was read, and no other, and `gh pr ready` goes out when the draft
  status differs. The lease of a new branch is empty, so git refuses the push when someone else made
  the branch. Each write but the push needs the remote branch at `head`. The command reads each
  write back, up to four times with the pauses of the push confirmation, and the write is `unknown`
  when no read shows it. The read back of an edit compares only the parts that it sent.
- **Create:** a create that GitHub applies after a lost answer would open a second pull request on a
  second run. So after a failed call the command looks for it by the head branch. One open pull
  request of the branch with the planned title, body, base and draft status is the create. Without
  one, the create is `unknown`, unless the error holds an HTTP status from 400 to 499. GitHub allows
  one open pull request per head and base, and `gh pr create` looks for it before it sends. So its
  refusal that one exists for the planned head and base is `not sent`, and the run ends with drift.
- **Grant:** with `--token`, every write needs the active `full-stop` grant of the branch and the
  repository, as "Grant" checks it. The head must be in that repository, and the signed-in account
  must be the author of the pull request. A force push drops each commit that `lease` reaches and
  `head` does not, and each of them must have the author email that `git config user.email` prints,
  so an unset or empty email covers no force push. A shallow clone can hide a dropped commit, so a
  grant covers no force push from one. The preflight checks this, and so does each write right
  before it is sent. A write that the grant does not cover ends the run with `needs-approval`.
  Without `--token` the command checks no grant and no author. The command does not attach files or
  link a stack, so a skill reports both as blockers under a grant.
- **Lock:** one publish at a time for a branch of a clone, in `fyr/pr-publish` in the git folder
  that the worktrees share. A create has no pull request ID yet, so the branch names the lock.
- **Output:** one line per write, and the URL of the pull request after the last one. When the diff
  between the merge base of `base` and `head` (checked with `--no-renames`) touches verification or
  governance files (`.github/workflows/`, `stomme.toml`, `knip.json`, `stryker*`, `vitest*`,
  `vite.config.*`, `sgconfig.yml`, `ast-grep/`, `.dependency-cruiser*`, `CODEOWNERS`, or
  `tests/laws/`), both the preview and the completed publish report list each touched path sorted on
  its own `Verification file: <path>` line; they omit those lines when untouched, and print
  `Verification files: unknown (<reason>)` when the base branch cannot be diffed locally. The result
  tags and exit codes match `fyr pr feedback publish`. Here, `needs-approval` names a write the
  grant does not cover. Drift wins over `needs-approval`, and `needs-approval` over `refused`,
  because a fixed plan would still need the grant.
- **Credentials:** a push URL may hold a token, so both publish commands remove the user part of
  every URL from what they print and from their stop messages. That includes the SSH form
  `<user>@<host>:<path>`, also with no path after the `:`, so an email address stays only when no
  `:` follows it. A URL with a user part in a title or body is printed without it, and is sent as
  the plan has it.
- **GH_REPO:** the command reads the local repository, so it exits 2 when `GH_REPO` is set.
- **Limits:**
  - The writes were tested against an in-memory GitHub, not the live one. The replay assumes that
    GitHub returns a title and a body as sent.
  - The command neither compares nor changes the base of a pull request that the plan read.
    `fyr pr parent` reports a base that would change only for a pull request in a stack.
  - It reads one page of open pull requests per head branch.
  - GitHub cannot take a title, a body or a draft change only when the old value still holds, so a
    change between the read before a write and the write itself is lost.

### PR stack

`fyr pr stack [<pr>...]` and `fyr pr stack --only <pr>...` print the open pull requests a skill
handles, so a skill that gets no number still finds every PR of its task. With `--only` it prints
exactly the given numbers. Without it, it also prints the current branch's PR and walks that PR's
stack. It never walks from a given number, because a PR the owner named or a thread linked must not
pull in neighbours that nobody chose. The current branch's PR prints as `current` even when it is
also given, because a skill writes only to the owner's own PRs and to the PRs the owner named.

- **Layers:** a layer is an open PR from this repository by the author of the current branch's PR,
  whose head is neither the default branch nor a locked branch. A branch is locked when branch
  protection covers it, or a ruleset blocks its update, deletion or force-push. Other ruleset rules,
  such as required status checks, often cover every branch, so they do not lock it. The walk goes
  down to the layer whose head is the current base, and up to every layer whose base is a head it
  found going up. It never walks up from a layer it found going down, so a shared base such as
  `develop` does not pull in its other children. A detached head or a bare repository has no current
  PR, and then it reads no open list.
- **Order:** parents come before children for every printed PR, whatever its source, and the PR
  number orders unrelated PRs. When only cycles and their children are left, the lowest number goes
  first, so given PRs that form a cycle print in an order that ends, with no problem.
- **Exit codes:** 0 when it prints an open PR, 1 when it prints none, and 2 for bad input, a failed
  `gh` or `git` call, a second page, or a walk from the current branch that meets a cycle or two
  open PRs with the same head. On a broken walk it still prints every PR the walk reached before the
  problem, and names the PRs that caused it.
- **Limits:** it reads one page of 100 open pull requests, and of 100 ruleset rules per head.
  Without `--only` it needs the branch of the working directory, so it exits 2 when `GH_REPO` names
  the repository instead.

It prints one line per PR, and a state always comes before a name:

```text
PR: <open|merged|closed> <number> <given|current|stack> base=<branch> head=<branch> oid=<sha>
```

### PR parent

`fyr pr parent <base> [--head <branch>] [--sha256 <digest>] [--json]` tells whether the PR of a
branch must join its parent's GitHub stack, and what would stop that. It writes nothing, so a skill
runs it first and again right before each write. It is its own command, not a part of
`fyr pr stack`, because `fyr pr stack` lists the PRs a task covers, while this command guards one
write.

- **This PR:** the open PR whose head is the branch, by default the current branch, in this
  repository or in the repository that the branch's remote pushes to. So a PR from the owner's fork
  counts, and gets no link, while a PR from another fork with the same branch name never counts. Two
  such PRs are a problem.
- **Parent:** none when the base is the default branch. Otherwise the open PR of this repository
  whose head is the base, or none. Two such PRs are a problem. The command reads only open PRs, so a
  parent that merged or closed reads as none. Both reads pass each branch as a GraphQL variable, so
  a name such as `a+b` reaches GitHub unchanged, and both read one page of 100. A second page fails
  the read, except for PRs whose head is the default branch: the command never reads those, because
  the default branch is no parent.
- **Stack tools:** only with a parent, `gh stack --version` must print 0.3.0 or later, or a version
  that is not a release, such as `dev`, and the Stacks API must answer. 0.3.0 pushes atomically and
  stops replaying commits of a merged parent. A repository with stacked PRs turned off answers 404.
- **Link:** a PR that is in no stack and has a parent needs a link. When the parent is in a stack,
  the command is `gh stack link <stack> <pr>`, which adds the PR on top and keeps every base below,
  because a link of PR numbers must list every PR already in the stack. Otherwise it is
  `gh stack link --base <parent's base> <parent> <pr>`, which keeps the parent's base. Without a PR,
  `<pr>` stays a placeholder for the number of the PR the skill creates.
- **Problems:** each one stops the skill, and the command reports each one that applies. A PR in
  another stack than the parent's must leave it and be linked, so the stops "with a link" apply to
  it too.
  - This PR is in a stack and its base would change, with or without a parent. `gh stack` owns a
    stacked base.
  - With a parent, this PR is in a stack the parent is not in.
  - With a link, the parent is in a stack but not at its top, because `link` adds on top.
  - With a link, a local branch name is only digits, because `link` pushes a local branch named like
    any of its arguments.
  - With a link, this PR has auto-merge on or is in a merge queue. A parent in no stack joins as the
    bottom, so the same holds for it, and its base must not be the head of another open PR, unless
    that base is the default branch. `link` refuses the first two after the PR is created, and the
    third needs the parent linked first.
  - With a link, the branch pushes to a remote that is not this repository. GitHub stacks only
    branches of one repository. Git pushes to every push URL of the remote, so each must name this
    repository's host, owner and name. Only an HTTPS, SSH, scp-like or `git://` URL names a
    repository, so a `file://` URL or a path never does. `ssh.github.com`, GitHub's SSH over port
    443, reads as `github.com`, but a host alias from the SSH config reads as another host. The
    problem names the remote, never its URL, which may hold a token.
- **Remote:** the remote that `git push` picks for the branch: `branch.<name>.pushRemote`,
  `remote.pushDefault`, `branch.<name>.remote`, then `origin` when it exists, else the only remote.
  With none, it prints `none` and a problem. Git also takes a URL in place of a remote name. Such a
  setting prints `none` and a problem that names the setting, never the URL, which may hold a token.
  The skill's push names the remote, so the remote that the command checked is the one the push
  uses. It also prints the owner of the repository that every push URL of the remote names on this
  repository's host, for `gh pr create --head <owner>:<branch>`, so gh does not guess the head
  repository. When the URLs name no single such repository, the owner is `none` and a problem.
- **Digest:** the SHA-256 digest of what a push and link depend on but the skill does not write: the
  remote and its push URLs, the parent with its base and stack, and the stack of this PR. The
  command prints only the digest of the URLs, never the URLs. With `--sha256 <digest>` of the first
  output, a different digest is a problem. So the rerun before each write checks these facts in
  code, not by the skill's reading. A parent that merged or closed reads as none, so the digest also
  covers its state. A PR that the skill created keeps the digest, because it is in no stack, and the
  skill compares that PR itself.
- **Exit codes:** 0 when nothing stops, 1 with a problem, 2 for bad input, such as an empty branch
  name or a head that is the base, or a failed `gh` or `git` call, and 4 when stack work cannot run:
  `gh` has no `stack` command, `gh-stack` is older than 0.3.0, or the Stacks API answers 404. Exit 4
  prints only the reason and the install or enable step. When another problem also stops, the
  command exits 1 and lists the reason among the problems, so the owner sees every stop. A
  `gh stack --version` that fails another way, or a Stacks API call that fails another way, such as
  a 403, is a failed call. It needs the local repository, so it exits 2 when `GH_REPO` names the
  repository.

It prints one line each for this PR, the parent, the link, the remote and the digest, then one line
per problem:

```text
PR: none | PR: <number> base=<branch> stack=none
         | PR: <number> base=<branch> stack=<number> position=<n> size=<n> stack-base=<branch>
Parent: none | Parent: <number> base=<branch> stack=...
Link: none | Link: <command>
Remote: none | Remote: <name> owner=<owner>
Digest: <sha256>
Problem: <text>
```

`--json` prints the same as one document: `head`, `base`, `remote`, `remoteOwner`, `pullRequest` and
`parent` as `null` or `number`, `baseRefName` and `stack` (`null` or `number`, `position`, `size`,
`baseRefName`), `link` as `null` or the command, `digest`, and `problems`.

### PR rebased

`fyr pr rebased <old-base> <old-head> <new-base> <new-head>` tells whether a rebase only moved a
branch onto a new base. A skill uses it before a force-push that may skip the owner's preview, so
the decision rests on a tested check, not on reading a diff by eye. The caller pins the four commits
before the rebase moves any ref: the old head is the remote head the push will replace.

- **Base-only:** the two ranges hold the same number of commits, and each new commit is the same as
  the old commit at its position. A commit is the same when its author name, email and date and its
  message match, and its tree is what `git merge-tree` gives for a clean replay of the old commit
  onto the new commit's parent. A replay that conflicts makes the commit changed. A linear range
  whose base and head did not move is base-only too, because the push then changes nothing.
- **Objects:** the comparison reads the objects a push sends, so it ignores replacement refs and
  grafts. Git prints the author and message in UTF-8, and text that does not decode makes the commit
  changed.
- **Why not `git range-diff`:** it compares text patches. It ignores file modes, binary contents,
  the position of a hunk and the order of the commits, so a rebase that changed any of them would
  pass. Commits are paired by position for the same reason: a reorder is a change.
- **Merges:** a merge commit in either range makes the rebase changed, and the pairs leave it out. A
  base-only rebase is a linear series.
- **Ancestry:** each base must be an ancestor of its head. Otherwise the range holds the right
  commits on the wrong base.
- **Exit codes:** 0 for base-only, 1 for changed, and 2 for bad input or a failed `git` call. A
  `git` call that fails with a message, such as on a corrupt object, is a failed call. Each argument
  must name one commit, and the command checks that before it compares anything. A revision that
  names a range or excludes a commit, such as `^<commit>`, is no commit.

It prints one line per commit position, then one line per problem, and the verdict last. A commit
past the end of the shorter range is dropped or added. A state comes before a name:

```text
Commit: <same|changed> <old sha> <new sha>
Commit: dropped <old sha>
Commit: added <new sha>
Problem: <text>
Rebase: <base-only|changed>
```

### PR restack

`fyr pr restack <pr> [--until <layer>] [--continue]` rebases each open layer above one pull request
of a GitHub stack onto the local head of the layer below it, the lowest first. A skill runs it after
a lower layer changed, such as by a fix or a rebase onto the default branch, and publishes each
layer afterwards.

- **Own loop:** the command does not call `gh stack rebase`, which rebases from one checkout. fyr
  keeps each branch in its own worktree, and git refuses to rebase a branch that another worktree
  has checked out. So each layer is rebased in the worktree that holds its branch.
- **No push:** the command never pushes, fetches or resets, and it moves no branch but a layer above
  `<pr>`. A push is a write that others see, so it stays with publish. The command turns off
  `rebase.updateRefs`, which would move other branches. It also turns off `rebase.rebaseMerges`, so
  the rebase that it starts holds only picks.
- **Layers:** a layer is an open PR whose base is the head of the layer below it. As in
  `fyr pr stack`, it is by the author of `<pr>`, and its head is neither the default branch nor a
  locked branch. A PR from another repository by that author stays in the chain, so that it is held
  and not skipped. A `<pr>` whose own head is in another repository, is the default branch or is
  locked has no layer. A `<pr>` that is not open, two layers on one head, a cycle, and a layer whose
  head another open PR has stop the command before any git change.
- **Until:** `--until` ends the chain at one layer, so the command neither reads, rebases nor
  continues a layer above it. A number that is no layer above `<pr>` stops the command before any
  git change.
- **Bases:** the new base is the local head of the parent, which can hold commits that are not
  pushed yet. The old base is the fork point that the reflog of the parent gives, so the old commits
  of a rewritten parent are not replayed. Without one, it is the merge base. A layer that already
  holds the new base is `current`, and the command does not touch it.
- **Held:** the loop stops at the first layer it must not rebase, because the layers above sit on
  it: no worktree holds its branch, its worktree has uncommitted changes or an untracked file, a
  rebase is in progress there, or it is from another repository. A file that git assumes unchanged
  or skips, and any change of a submodule, count as uncommitted changes. A listed worktree holds no
  branch, also when it is locked, when its folder is gone or git there names another repository. A
  layer that needs a rebase is also held when its branch does not hold the head of its PR, because
  the remote then moved on its own. A `current` layer skips that check, because a layer that an
  earlier run rebased holds the old PR head no longer until it is pushed.
- **Conflict:** the command leaves the rebase in progress for the agent to resolve and leaves the
  layers above. `rerere` does not stage a resolution of its own. Any other failure of a rebase stops
  the command with exit 2 and leaves the rebase state as it is, because the command cannot tell its
  own rebase from one that another process started there.
- **Continue:** `--continue` continues the rebase of the lowest layer that has one, then runs the
  loop from the start. The continued layer prints `changed`, because a resolved conflict is never
  base-only. A failure other than a conflict keeps the rebase, because it holds the resolution. The
  layer is held, and its rebase stays as it is, when the rebase has an update of another branch
  queued, when a step that is left is not a pick, or when the branch does not hold the head of its
  PR. A step such as `exec` can move any branch.
- **Objects:** every `git` call reads the objects and the history that a push would send, so it
  ignores replacement objects and grafts. No call lets a partial clone fetch a missing object.
- **Verdict:** a rebased layer is `base-only` or `changed` by the rules of `fyr pr rebased`.
- **Exit codes:** 0 when every layer is `current`, `base-only` or `changed`, also without any layer,
  which prints nothing. 1 when a layer is `held` or in `conflict`: the agent, by the line. 2 for bad
  input, a set `GH_REPO`, a problem with the chain, `--continue` with no rebase in progress in any
  layer, or a failed `gh` or `git` call.
- **Limits:**
  - The command reads one page of 100 open pull requests, and exits 2 when GitHub holds more.
  - A layer that was rebased and not pushed is held when its parent moves again.

It prints one line per layer, and a state comes before a name:

```text
Layer: current <pr>
Layer: <base-only|changed> <pr> old=<sha> new=<sha>
Layer: conflict <pr> <file>, <file>
Layer: held <pr> <reason>
```

### PR wait

`fyr pr wait [<pr>] [--until ready|green|any-change] [--timeout <minutes> | --deadline <instant>]`
waits for one pull request to change. It prints one line per event, and it exits when its condition
holds, when the pull request ends, when the pull request needs action, or when its timeout or
deadline passes. A skill uses it to wait in any harness, because a harness may offer no way to watch
a pull request. It reads the pull request with the query of `fyr pr status`, so both commands count
checks and bot reviews by the same rules.

- **Repository:** the command asks `gh` once, when it starts, which repository it uses. Every later
  call of the run names that owner and that name: the search for the pull request of the branch,
  each read, and each compare. The listener gets the address that a read returned. So a run keeps
  its repository when the one that `gh` uses changes, as after `gh repo set-default`. The question
  costs 1 GraphQL point per run.
- **Events:** an event is a difference between two reads of the pull request. The events are: the
  head moved, a counted check finished, all counted checks finished, a bot finished its review of
  the head, someone else wrote a comment, a review or a reply in a thread, the merge state became
  `BEHIND` or `DIRTY`, the base branch moved and touches a file of the pull request, and the pull
  request merged or closed. Someone else is anyone but the author of the pull request and the
  signed-in user. A check that starts again, a draft that becomes ready and a thread that is
  resolved are not events. GitHub makes a review for each reply that is written on its own. That
  review is no event, so such a reply prints one `Reply` line. A review that gives a verdict, has a
  summary or starts a thread is an event beside its replies. A bot finished its review when it is
  asked no longer and shows a new review of the head. A review is new when the read before did not
  show it. A review that arrives while the bot is asked stays new until a read finds the bot asked
  no longer, and that read reports it. Each such review prints its own line. So a bot that reviews
  one head twice is reported twice, also when both reviews arrive between two reads. A request that
  is taken back reports nothing when the read that finds the bot asked no longer shows no new review
  of the head. The command cannot tell a request that is taken back from one that a review ended, so
  that read reports a new review whether it arrived while the bot was asked or after the request was
  taken back. A check is told apart by its name and its app, so each of two apps that report a check
  of one name gets its own event and its own line, also when both finish between two reads. Runs
  that share a name, an app and a result print one line.
- **Heads:** checks and bot reviews belong to one head. After the head moved, each finished check
  and each finished bot review of the new head is an event, also when it ended as on the head
  before.
- **Base:** the base branch moved when its head differs from the one that the read before found. The
  move is an event when the commits between the two heads change a file that the pull request
  changes too, and the line names how many such files. The command asks GitHub for the files with
  one compare call per move. After a rollback or a force push the new head lacks commits of the old
  one, and GitHub lists their files only from the other side. The command then compares once more in
  the other direction and counts the files of both answers. A move that touches no file of the pull
  request is no event. When `gh` exits with a status of its own for a compare call, as it does when
  GitHub answers with an error, or prints an answer that the command cannot read, the files are
  unknown. The command then prints `Base: moved` without a count and saves the new head, because
  GitHub may never know the old head again after a force push, and the next run would fail in the
  same way. A `gh` that cannot start or that ends without an exit status exits 2 as for every other
  call. GitHub can also answer a read without a list of the files that the pull request changes.
  Those files are then unknown, so the command asks for no compare and prints `Base: moved` without
  a count. A move is an event only and never needs action by itself: it ends `--until any-change`
  and keeps `ready` and `green` waiting. A branch that must be up to date shows as `BEHIND`, which
  GitHub reports under a rule that requires an up-to-date branch. A pull request that merged or
  closed reports no move, because a merge moves the base branch itself.
- **Conditions:** `ready`, the default, is the verdict of `fyr pr status`. `green` holds when every
  counted check passed, by the rules of `fyr pr status`, so a head without any counted row is not
  green. A visible missing required check is counted and is not green. Skipped checks never report
  again, so a head where every counted check was skipped or ended neutral is green. The command then
  prints `Checks: none passed` before it ends, whatever ended the wait. `any-change` holds at the
  first event.
- **Needs action:** a failed required check, `DIRTY`, and `BEHIND` when a ruleset or the branch
  protection requires an up-to-date branch need action for as long as they last. A rule requires one
  only when it also names at least one check, as on GitHub. The command looks for problems after
  every read, including the first one and the first one after a restart. Optional failures do not
  cause the wait to exit for action. A comment, review or reply of someone else needs action once,
  as the event of the read that finds it, so a restart does not report an old comment again. Every
  other event prints its line and the command keeps waiting.
- **Exit codes:** 0 when the condition holds or the pull request merged, 1 when the pull request
  needs action or closed without a merge, and 2 for bad input, a failed `gh` or `git` call, a saved
  state it cannot read, or a lock that another watcher holds. It exits 3 when the timeout or the
  deadline passed first. After each read the command looks at these in order: merged, closed, needs
  action, condition, timeout. So a new comment or a conflict exits 1 also when the condition holds,
  and a pull request that merged or closed has no problem left.
- **Timeout:** `--timeout <minutes>` takes a whole number of at least 1, and without it or
  `--deadline` the command waits for as long as it takes. The time starts when the command starts.
  The command reads the pull request once more when the time is up, so it listens and sleeps no
  longer than the time that is left, rounded up to a whole second for the listener. When that read
  gives no other exit, the command prints `Timed out` and exits 3. A caller that cannot wait without
  an end uses it to get control back.
- **Deadline:** `--deadline <instant>` ends the wait at an instant instead of after a number of
  minutes, so a caller that waits several times within one budget sets the end once. The instant is
  a date, a time in whole seconds and an offset, such as `2026-12-09T21:00:00Z` or
  `2026-12-09T22:00:00+01:00`, so it means the same on every machine. The command refuses a date or
  time that does not exist, such as February 30. It measures the time left to the instant on the
  wall clock, which also counts the time that the machine slept, so a wait that spans a suspend ends
  at the first read after the machine wakes. A listen or a sleep that the suspend interrupts still
  runs out its time awake, so that read can come up to 60 seconds after the instant. A timeout runs
  on the monotonic clock instead, so a change of the wall clock does not move it. An instant that
  has passed still gets one read, and the command then exits as for a timeout. `--timeout` and
  `--deadline` cannot be given together.
- **Saved state:** the command keeps what each read found in `fyr/pr-wait/`, inside the folder that
  `git rev-parse --git-common-dir` prints, which all worktrees of a repository share. A file is
  named after the node ID of its pull request, which stays when the repository is renamed or moved.
  A name can go to another repository during a run, as when the watched repository is renamed and a
  new one takes its name. A later read then returns the pull request of the same number there. The
  command tells that by the node ID of the first read. It then saves nothing, names both addresses
  and exits 2. A watcher that starts compares the saved state with the pull request, so it reports
  what arrived while no watcher ran. The state holds the head of the base branch, so this includes a
  move of the base branch. A first watcher has no saved state. It starts from what it reads, so it
  reports problems, later changes and a pull request that is no longer open.
- **Saved format:** a state file holds its format in `version`, which is 1. The command reads only
  that version and refuses a key it does not know, so it never acts on a state whose meaning it
  cannot tell. A file without a version, or with another one, exits 2 with a message that says to
  delete the file and run the command again. fyr does not read the state files of earlier formats.
- **Lock:** one watcher at a time may wait for a pull request, because two would both report each
  event, and two agents would act on it. The lock is a file beside the saved state that holds the
  process ID of its watcher. A lock whose process has ended, or that names no process, is free. The
  node ID of the pull request names the lock too, so a watcher reads the pull request once to learn
  it. It compares and saves only reads from after it took the lock, because another watcher may
  report and save until then.
- **Waiting:** `gh event listen` wakes the command when GitHub reports an event. A review comment
  and a reply in a thread each count as a review there, so they wake it. It is a preview, it reports
  no comment in the conversation of the pull request, and it does not replay an event from before it
  started to listen. It reports no move of the base branch either. So the command reads the pull
  request after each wake-up and after each timeout of 60 seconds, and an event only says that a
  read is due. When `gh event listen` fails, the command says so on stderr and reads every 30
  seconds for the rest of the run. One read costs 1 of the 5,000 points per hour that GitHub gives
  GraphQL, so a watcher uses at most 120 points per hour for its timed reads. A move of the base
  branch costs one or two calls of the REST API on top.
- **Limits:**
  - The command reads the 100 newest comments and the 100 newest comments of each thread, and the
    limits of `fyr pr status` apply.
  - The saved state names only the comments that the last read showed. A comment that leaves the 100
    newest and comes back, after a newer one is deleted, is reported again.
  - The command knows the review that GitHub makes for a reply only by that reply. In a thread with
    more than 100 comments, a reply leaves the 100 newest. Its review then counts as a review of its
    own and prints one `Review` line. Such a review of a bot counts as a bot review too. The other
    way needs a review that starts a thread and also holds a reply, with no verdict and no summary.
    When the comment that starts the thread leaves the 100 newest and the reply stays, it counts as
    the review that GitHub makes for a reply. It then prints no `Review` line, and for a bot no
    `Bot review` line.
  - An event is a difference between two reads. A check that runs again and ends with the same
    result on the same head between two reads is no event.
  - The command knows the first 100 files that the pull request changes, and GitHub lists at most
    300 files in each compare answer. A move that touches only files past those counts is no event.
    After a rollback or a force push, the two answers can together list up to 600 files.
  - The command knows a file of the pull request by its new path only, because GitHub names no old
    path for it. A change of the base branch to the old path of a file that the pull request renamed
    does not count.
  - A move of the base branch is reported also when the head of the pull request already holds the
    new commits of the base branch.
  - The command leaves out what the signed-in user wrote, and it names the saved state after the
    pull request only. After `gh auth switch`, the comments, reviews and replies of the account
    before count as new, unless that account wrote the pull request.
  - GitHub shows every deleted account as `ghost`. While the author of the pull request is a deleted
    account, the command leaves out the comments, reviews and replies of every other deleted account
    too.
  - A `gh` call has no time limit of its own, and the command looks at its timeout only between two
    calls. A `gh` call that stalls delays `Timed out` and keeps the lock for as long as it stalls.
  - The first read sets the node ID that later reads must match. When the watched repository is
    renamed and a new one takes its name between the start and that read, the command watches the
    pull request of the same number in the new repository.
  - A watcher holds a recovery lock while it checks and removes an ended lock. Only one watcher can
    take the main lock.
  - A lock stays held after its watcher ended when another process got the process ID of the
    watcher. The same holds for a lock that a process wrote where process IDs are counted apart,
    such as a container that shares the git folder. Deleting the lock file frees it.
  - The command prints the lines of a read before it saves the state. When the save fails, the
    command exits 2, and the next run prints those lines again. A repeated line is the chosen trade,
    because a lost line hides an event for good.

It prints one line per event, and a state comes before a name, as in `fyr pr status`. A problem
prints the line of its event: `Check: failed <name>`, `Merge state: DIRTY` or `Merge state: BEHIND`,
or `Mergeable: CONFLICTING` when GitHub cannot merge a branch whose merge state shows no conflict.
Skills read these lines, so a change to them is a change to this ADR:

```text
Head: <sha>
Check: <passed|failed|skipped|neutral> <name>
Checks: finished
Bot review: this-head <login>
Comment: <login>
Review: <state> <login>
Reply: <login>
Base: moved, touches <n> files | Base: moved
Merge state: <BEHIND|DIRTY>
Mergeable: CONFLICTING
State: <merged|closed>
Checks: none passed
Timed out
```

One read prints its events in this order, with `Check` and `Bot review` lines sorted as text. Then
it prints each problem that none of its events named, and `Timed out` comes last. A failed check is
a problem for each app that reports it, so two apps whose check of one name failed print two lines.
`Review` prints the state as GitHub names it, such as `CHANGES_REQUESTED`.

### Grant

`fyr grant start <full-stop|full-send> --branch <branch> --task <text> --words <text> --source <owner|schedule> (--dry-run | --sha256 <digest>)`
records the grant of the owner for one task on one branch. A command that writes without a per-write
approval checks it, so a skill cannot skip a preview on its own say.
`fyr grant show [--branch <branch>] [--json]` prints the active grants of the clone, and
`fyr grant end --branch <branch> --token <token>` removes one.

- **Record:** the kind, the branch, the repository that gh uses as `owner/name`, the task, the words
  of the owner, the source, the start time and a random token. `start` prints the token. Only a
  caller that holds it can write under the grant or end it, and `show` never prints it.
- **Store:** one file per branch in `fyr/grants/`, inside the folder that
  `git rev-parse --git-common-dir` prints, so every worktree of the clone sees the grant. The file
  is named by the SHA-256 of the branch, because a branch can hold a slash and two branches can
  differ only in letter case. The record holds the exact branch. The record holds the token, so its
  file has mode 0600, and the folder has mode 0700 when fyr makes it. A record cannot be read when
  its branch is not the one its file is named by, when its start time names no real instant, or when
  it starts more than a minute after now, so a copied or edited file never passes the check. `end`
  with the token still removes a record that starts in the future, because the holder of the token
  owns the grant.
- **Ceiling:** `git config --local fyr.grant.max` names the highest kind that the clone allows,
  `full-stop` or `full-send`. `full-stop` is below `full-send`, and unset allows none. The owner
  sets it once per clone. A global or system value does not count, so it never grants on a clone
  whose owner set nothing.
- **Refusals:** `start` refuses the default branch of the repository, a branch with an active grant,
  a kind above the ceiling, and `full-send` from a schedule, whatever the ceiling. When gh names no
  default branch, as for a repository without commits, it refuses every branch, because any branch
  could become the default. It prints each refusal that applies on its own line.
- **Expiry:** a grant expires 90 minutes after its start, near the caps of a run, so a grant that a
  crashed run left does not outlive it for long. An expired grant counts as absent for `start`,
  `show` and the check. `end` with the token still removes it.
- **Digest:** `--dry-run` prints the record without its start time and token, which only the write
  makes, and the SHA-256 of that text. `--sha256` writes only the record with that digest. It takes
  the lock of the branch, `fyr/grants/<SHA-256 of the branch>.lock`, through the lock module of
  `fyr pr wait`, and reads the repository, its default branch and the refusals again under it. `end`
  takes the same lock. When the lock cannot be released after the step, the command still prints its
  result and exit code, and names the lock problem on stderr. The lock then names an ended process,
  so the next run removes it.
- **Check:** `fyr pr merge` and `fyr pr publish --token` call one check. `fyr pr feedback publish`
  does not call it yet. The check asks for an active grant of at least the needed kind, for the
  branch and the repository, with the token. Each other case is its own refusal: no grant, expired,
  another repository, a wrong token or a lower kind.
- **Scope:** a grant covers PR publication and routine feedback writes on its branch in its
  repository, including standalone resolutions and check reruns. A `full-send` grant also covers the
  merge. Comment drafts need explicit acceptance. Closing a PR and writes to another branch fall
  outside the grant. Linear writes need no grant, as ADR 0011 decides.
- **Trust:** the record stops honest mistakes, not forgery. Any agent can run `fyr grant start` or
  edit the file. The ceiling, the expiry and the token keep an agent from acting on a grant that it
  did not start.
- **Exit codes:** 0 when the step is done, 1 for a refusal, and 2 for bad input, such as a `start`
  branch that `git check-ref-format --branch` refuses or expands to another name, a digest that
  differs, a lock that another run holds, a ceiling that names no kind, a record that cannot be
  read, and a failed `gh` or `git` call. It exits 4 when `gh` or `git` is not installed, and names
  the tool. The last line names the result, and `--json` holds it as `result`. `show` and `end` only
  look up the record of a branch, and no record holds a name that git refuses, so such a name finds
  no grant.

It prints one fact per line, and a state comes before a name. The dry run prints the record as JSON
first, because the task and the words can hold any text except a value that starts with `--`, which
reads as the next option:

```text
Digest: <sha256>
Started: <instant>
Expires: <instant>
Token: <token>
Grant: <kind> <branch> repository=<owner/name> source=<source> started=<instant> expires=<instant>
Grants: none
Refused: <text>
Result: <dry-run|started|active|none|ended|above-ceiling|scheduled-full-send|default-branch|no-default-branch|grant-active|wrong-token|no-grant>
```

`--json` of `show` prints `grants[]` with `kind`, `branch`, `repository`, `task`, `words`, `source`,
`startedAt` and `expiresAt`, and `result`. On a record or grant folder that cannot be read, it
prints `problem` and `result` `unreadable` instead, and exits 2. A refused dry run or start ends
with the tag of its first refusal, in the order ceiling, schedule, default branch, active grant.

### Review records

`fyr review record --report <file> --base <commit> --head <commit> --from <commit> [--previous <file>] --status <complete|incomplete> --independence <kept|lost> --findings <json-file>`
records one review round of a range, and
`fyr review verdicts --report <file> --verdicts <json-file>` adds the triage verdicts of a report.
`fyr review status --base <commit> --head <commit>` says whether the records cover a range and
settle its findings. It runs the merge check of `fyr pr merge` and changes no record, ref or file of
the checkout. The comparison with a rebased round can leave loose git objects. ADR 0003 decides why
the records exist and what they hold.

- **Store:** one JSON file per report, beside it in `fyr/reviews/` inside the folder that
  `git rev-parse --git-common-dir` prints, named as the report with `.json` for `.md`. The report's
  name is unique in the folder, so it is the record's ID. Every read decodes the record with its
  schema and checks that it holds the record of its own report. A JSON file there is a record only
  beside the report of its name, and only when that report is a regular file named for a range, so
  an input file kept in the folder is not read. Only fyr writes a JSON file beside a report, so one
  that fails either check stops the command and names the file.
- **Record:** `version`, 2; `report`, a Markdown file name with no slash; `base`, `head` and `from`
  as full commit IDs, where `from` is `base` for a whole-range round and the head of the previous
  round otherwise; `previous`, the report of the round before it, or `null`; `status`, `complete` or
  `incomplete`; `clean`; `independent`, true for `kept`; `findings`; and `verdicts`, by finding ID,
  `{ "verdict": "fixed", "commit": <full ID> }`, `{ "verdict": "follow-up", "ticket": <ID> }` or
  `{ "verdict": "not-worth-changing" | "incorrect" | "blocked" }`.
- **Finding:** `id`, the number in the report; `place`, the path from the repository root with a
  line where there is one; and `status`, `confirmed`, `unsure` or `resolved`. A confirmed one also
  holds `rating`, `low`, `medium` or `high`; `writeSafety`; and `origin`, `added` or `existing`. A
  later round lists a finding again under its first ID, and `resolved` says that it is gone.
- **First format:** a record with no `version` holds only the IDs of its findings. The commands
  still read it, so a clone with old records keeps working. The merge check refuses a chain that
  holds one with `old-record`, and no later round clears it, since nothing says how harmful its
  findings are.
- **Independent:** a record saved before the field existed reads as not independent. A record that
  is not independent never covers a range for the merge check, also after a rebase carried it over.
  Its findings still count, and neither its verdicts nor its `resolved` settle a finding.
- **Clean:** `record` refuses a round, other than a `-dirty` one, unless `HEAD` is `head` and
  `git status` shows no change, untracked files and every submodule change included, so a round is
  recorded before any fix. One `git status --porcelain=v2 --branch` call reads both, so a checkout
  between two reads cannot pass. `git status` skips a file that git assumes unchanged or skips, so
  such a file, which `git ls-files -v` shows for the whole tree, counts as a change, also in a
  sparse checkout. `record` writes a record as clean unless its report is `-dirty`, which reviewed
  changes no commit holds, or the clone replaces history. The merge check starts at no record that
  is not clean. A chain can reach one through `--previous`, and then its findings count and its
  verdicts do not.
- **Objects:** `record` and `verdicts` read commits and the checkout without replacement refs or
  grafts, which a push does not send. A clone that holds a replacement ref or a graft file makes the
  record not clean, since a review helper's plain git reads follow them.
- **Previous:** a whole-range round covers its range alone. `--previous` names the round whose
  findings it answers, of any `base`, and `record` never picks one, because the checker takes the
  finding IDs from the report that the skill chose. Without it, the earlier round stays a chain of
  its own for the merge check. Any other round continues only a record of its own `base` whose head
  is `from`. When several records match, a clean, complete, independent one wins over the others,
  then the latest round at that head, by the number of a repeated report (`x.md`, `x-2.md`,
  `x-3.md`), and among equals the first report name in code point order, so the choice never depends
  on the order the folder lists its files in. Only one clean, complete, independent record may end
  at `from`, so that each round continues one chain.
- **Input files:** the findings file is a JSON array of findings as the record holds them, with
  distinct, non-empty IDs and no control character in a text. The verdicts file is a JSON object
  from finding ID to a verdict as the record holds it, where a fixed commit is any name git resolves
  that has no control character. A `--base`, `--head` or `--from` that holds a NUL is a bad
  argument, since git takes no argument with a NUL. A key that the schema does not name fails the
  call, so a typo shows in the round that made it. A key that an object of either file or of a
  record holds twice fails the call, since JSON readers keep only the last value.
- **Refusals:** `record` refuses a report that does not exist, is not in `fyr/reviews/`, is not a
  Markdown file or is not a regular file; a report not named `<base>..<head>.md` with full commit
  IDs, where `-dirty` and a repeat number such as `-2` may come before `.md`; a report named for
  another `base` or `head` than the call, so no record vouches for a head nobody reviewed; a commit
  name that names no commit; a `base` or `from` that is no ancestor of `head`; a report that has a
  record; a checkout that is not `head` with no change, for a report that is not `-dirty`; a `from`
  that is not `base` and that no record of the same `base` has as its head; a `from` whose chosen
  record is not clean; a `from` that more than one clean, complete, independent record of the same
  `base` has as its head; a `--previous` without a record, with a chain that has a gap or a loop, or
  for a round that does not read from its base; and a finding with the origin `existing` whose place
  names no file of the head, or a file that the range added. git finds renames, so a moved file is
  not an added one. `verdicts` refuses the same reports, a report without a record, a chain from it
  through `previous` that reaches a record that does not exist, one whose `head` is not the `from`
  of the record after it unless that one read its whole range, or one it saw before, a finding ID
  that no record of the chain lists, and a fixed commit outside `<base>..HEAD`. A fix lands after
  the round that found it, so the range ends at the checkout, not at the round's head. A later
  verdict of a finding replaces the earlier one.
- **Writes:** each command takes the lock of the record through the lock module of `fyr pr wait`,
  named by the SHA-256 digest of the report name so a long name fits, and checks and writes under
  it. It writes the record to a part file of a random name and renames it into place, so a reader
  never sees a part of it and no planted link can redirect the write. A failed write removes the
  part file. The commands write local state that no owner approves, so they have no `--dry-run` and
  `--sha256` pair.
- **Exit codes:** 0 with `Result: recorded`. Each refusal is a call to fix, so it exits 2 and prints
  one `Refused:` line per refusal and the tag of the first as `Result:`. A refusal prints each path,
  report name, commit name and finding ID in JSON quotes, with U+0085, U+2028 and U+2029 escaped
  too, so a control character or line break in it cannot start a false line. The stop line of a lock
  that another run holds quotes the report name the same way. The tag is one of `missing-report`,
  `report-outside-reviews`, `report-not-markdown`, `report-not-file`, `report-not-range`,
  `report-range-mismatch`, `unknown-commit`, `base-not-ancestor`, `from-not-ancestor`,
  `record-exists`, `checkout-not-at-head`, `unknown-from`, `ambiguous-from`, `unclean-from`,
  `unexpected-previous`, `unknown-previous`, `unknown-place`, `existing-in-added-file`, `no-record`,
  `broken-chain`, `unknown-finding` or `fixed-outside-range`. `status` exits 0 with
  `Result: settled`, and 1 with one `Refused:` line and the tag of the merge check as `Result:`.
  `unreviewed-head` means that the head needs a round. Bad arguments, an input file that cannot be
  read or decoded, a record that cannot be read, a lock that another run holds and a failed `git`
  call also exit 2, on stderr. It exits 4 when `git` is not installed. A lock release that fails as
  the command ends turns its result into a stop on stderr with exit 2. The stop names the refusal
  when there was one, so it then prints no `Refused:` or `Result:` line, and a record or verdict it
  saved stays saved.

### PR merge

`fyr pr merge <pr> --token <token>` merges one pull request. A `full-send` run merges with nobody
watching, so the command, not a skill, checks that a grant covers the merge and that a complete,
triaged review saw the exact head.

- **Repository:** the command first reads which repository `gh` uses, and every later read and write
  names that one. The default of `gh` can change between two calls.
- **Refusals:** the command checks in this order, and the first check that fails ends the run with
  its tag and no merge:
  - `not-ready`: `fyr pr status` does not call the head ready.
  - `no-grant`: the head is in a fork, or no active `full-send` grant with the token covers the head
    branch in this repository. A fork can have a branch of the same name as a granted one.
  - `stacked`: the base is not the default branch.
  - `not-verified`: a line of the body holds the marker `**Not verified:**` or `**Not verified**:`,
    with an item. The marker counts in any letter case and with any space between its words, after
    up to three spaces or heading signs, and at the start of a list item, a task item or a quote at
    any depth. Text after it is an item. So is the first line below it that is not blank, unless
    that line is a heading or holds only a bold label. Only a space or a tab after number signs
    makes a heading. A plain Markdown heading named `Not verified` also counts as a marker, with or
    without a colon.
  - `merge-method`: the repository allows no merge method, or more than one while
    `git config fyr.merge.method` names none of them as `merge`, `squash` or `rebase`.
  - `unreviewed-head`, `old-record`, `untriaged-finding`, `blocked-finding` or `open-finding`: the
    merge check refuses.

  The checks of the pull request and the grant run again right before the merge call, since the
  status, the base, the body and the grant can change while the other checks read. A head that moved
  meanwhile is `head-changed`.

- **Merge check:** it takes the merge base from GitHub's compare of the base and the head, and the
  head that the status read judged. Both must be in the local repository, and the command fetches
  nothing. It reads commits without replacements or grafts, which a push does not send.
  - Its candidates are the clean review records of that merge base whose head is the merged head or
    a commit that the head holds. It also compares each clean record that does not end at the merged
    head, and whose commits are local, with the merged range, as `fyr pr rebased` does. A
    `base-only` result carries the record over and makes it a candidate.
  - It needs one sound chain from the merge base to the head. The chain starts at an independent
    candidate of the merged head or at a carried record. It runs back through `previous` to the
    first round that reads from its base. The rounds before that one cover nothing, but the walk
    must reach the first of them, because a gap can hide findings. That base is the merge base, or
    the base of the carried record, and every round that covers is clean, complete and independent.
    Without such a chain the head is unreviewed. The refusal names the problem of the first failing
    record, by the order of **Previous** under Review records.
  - The findings of every tip must be settled. A tip is a candidate that the chain of no other
    candidate reaches. A chain that ends in a loop reaches no record for this, so every record of a
    loop is a tip. Its chain is checked as far as it runs, also when it is broken. In one chain, the
    order of the tags above decides which finding the refusal names. The refusal is that of the
    first failing tip, in the order of **Previous**.
  - The newest round that lists a finding decides. When it says `resolved`, the finding is settled,
    but only a clean, complete, independent round can say so, and only while the newest verdict of a
    clean, independent round, from the last round that listed it open on, is `incorrect`, or `fixed`
    in a commit that the head holds. So a rebase that drops the fix reopens it. Else the finding
    needs a verdict from a clean, independent record of that round or a later one, so an older
    `fixed` does not count. A finding without one, or fixed in a commit that the head does not hold,
    is untriaged. For a carried record, a fix commit counts as the commit that replays it.
  - Any verdict besides `fixed` and `blocked` leaves the finding in. It then passes only when it is
    added, low and not write safety, or existing and not both high and write safety. Else it is an
    `open-finding`, as is an unsure one. The most harmful rating, tag and origin of all rounds
    count, so a later round cannot lower the bar. A finding that triage calls incorrect is no
    exception: a later round must resolve it, since the agent that wrote the change also triages it.
- **Merge:** `gh pr merge <pr> --match-head-commit <head>` with `--merge`, `--squash` or `--rebase`,
  and never `--admin` or `--auto`. The command then reads the pull request back, also after a call
  that failed. A pull request merged at that head is a merge, and one in a merge queue at that head
  is `merge-queued`. A call that GitHub refuses because the head branch was modified is
  `head-changed`. Every other state or failure leaves the outcome unknown, a queue entry at another
  head included.
- **Auto-merge:** on a branch with a merge queue, the merge call can turn auto-merge on. When the
  outcome is unknown and the read did not show the pull request merged, the command runs
  `gh pr merge <pr> --disable-auto`, then reads the pull request back. The outcome stays unknown,
  and its message says whether the read still shows it in a merge queue or set to merge on its own.
- **Exit codes:** 0 with the merge commit. 1 for a refusal, `merge-queued` and `head-changed`. 2 for
  bad arguments, and for a `gh` or `git` call that fails or a grant or record that cannot be read
  before the merge call. 4 when `gh` or `git` is not installed. 5 when the outcome is unknown, or
  when the result of a sent merge call cannot be printed.
- **Limits:**
  - `--match-head-commit` holds the head only. A change of the status, the base branch or the body
    between the last check and the merge call is not seen.
  - The command knows `head-changed` by the words `Head branch was modified` in the message of `gh`.
    A refusal in other words reads as unknown.
  - A branch rule can allow fewer merge methods than the repository does. GitHub then refuses the
    call, and the outcome reads as unknown.
  - The merge was tested against a fake `gh`, not the live GitHub.
  - A round that ends before the head is not carried over a rebase. After a rebase, its findings are
    read only through a later round that continues it.
  - A chain with a gap, as after a deleted record, does not show the findings behind the gap. A
    record there is still read on its own when it is a candidate.

It prints the merge commit, or the result with its reason:

```text
Merge: <sha>
Refused: <text>
Unknown: <text>
Result: <not-ready|no-grant|stacked|not-verified|merge-method|unreviewed-head|old-record|untriaged-finding|blocked-finding|open-finding|merge-queued|head-changed|unknown>
```

### Coding defaults

The general coding guide and the TypeScript guide are global rules too, in `rules/coding.md` and
`rules/typescript.md`, so they reach work repositories that do not use stomme. They are the one
exception to keeping rules short: together they cost about 1,800 tokens in every session. Code is
written in passing during most tasks, so a skill would not load in time.

- **Source:** `pnpm run rules:sync` renders them from fyr's own `docs/stomme/`, which the stomme pin
  already records and checks. Relative links point at the pinned stomme release on GitHub, so they
  resolve in any repository. The full check fails when a committed file differs from a fresh render.
- **Scope:** the TypeScript guide loads in every session and every harness, without Claude Code's
  path scoping. It is small, its opening sentence limits it to TypeScript files, and one behavior
  across harnesses is easier to trust.
- **Precedence:** a stomme project also carries its guides in its own `AGENTS.md`, so the owner's
  sessions there load the text twice, possibly from two stomme releases. Each global file says that
  a repository's own rules win over these defaults.

### Skills

There is one tree of skills for every harness. Skill bodies name actions and `fyr` commands, never a
harness's tool names. A short map per harness turns actions into its tools, and the routing text for
an orchestrator such as T3 is a separate rule that is swapped whole. The full check fails when a
skill names a harness tool or a `fyr` command that does not exist, and it holds the skills to a size
budget.

The Pi package also loads the destructive-command safety package, so Pi workers get the same
protection as Claude Code and Codex.

## Consequences

### Positive

- One set of skills and checks works in every harness, and a harness change touches only routing
  text.
- fyr keeps a few thousand lines of code where Tau had tens of thousands.
- Skills improve as text, without a release of tooling.

### Negative

- fyr cannot force an agent to load a skill or call a tool. Skill descriptions must route well,
  because agents, not the owner, load most skills.
- Behavior Tau gave every worker through its profiles must now travel in each delegation brief.
- Pi-only features such as batched tool calls are lost, and each harness gets only what it supports
  natively.

## Alternatives considered

### A generated copy of the skills per harness

Render one installable tree per harness and fail CI while a copy is stale, as pstack does. Deferred
because fyr's skill bodies are the same in every harness. Generation is worth its cost once a real
difference between harnesses appears.

### Model routing in T3 Code or a fyr command

Add role defaults to T3 Code's project settings, or a `fyr route <role>` command that prints the
target. Rejected because T3 settings reach no harness outside T3, a fork change needs maintenance,
and the table is text that agents can apply without code. A per-project config was rejected too: the
user's Codex instances differ only in usage, not in which projects they serve.

### Prefer a harness's tools when it has them

Use T3's pull request, CI and issue tools whenever they exist. Rejected because they make in one
call what fyr sends as a command: T3's pull request create pushes the branch, its rerun is not the
planned `gh run rerun` and selects every failing check when no check is named, its review always
submits, and its issue tools write to the tracker outside the tracker command.

### Trim Tau in place

Keep Tau and cut its orchestration. Rejected because Tau is built on Pi extension APIs throughout,
so it cannot run under Claude Code or Codex, and its documents would keep steering agents towards
the pane-based design.

### An MCP server only

Expose all of fyr as MCP tools. Rejected because agents decide whether to call a tool, so MCP alone
cannot carry procedures, and skills already work in every harness. Every harness now supports MCP,
but each needs its own registration and sign-in, tool schemas cost context in every session, and
hooks and CI cannot call it.

### Coding guides only through links or the repository

Keep the coding guides linked from `AGENTS.md`, or only in each repository's stomme block. Rejected
because agents rarely open links before they write code, and work repositories without stomme would
get no coding rules at all.

### A session-start hook that loads the guides

Load the guides at session start, as Tau's Pi extension did. Rejected as the only path because hooks
differ per harness, and a harness-only feature may only add to a path that works everywhere.

### A separate stomme guides bundle

Commit the output of `stomme guides` and render the global rules from it. Deferred because fyr's own
`docs/stomme/` already holds both guides under the same pin. A bundle is worth adding once fyr needs
a guide outside its own selection, such as a global Rust guide.

### A list of account folders

Keep the account folders in a fyr config file, or take them as flags on each run. Rejected because
the list drifts from the folders the owner signs in with, and a missed account silently loses its
rules. The `_<name>` suffix is a convention the owner already follows.

### A record of installed paths

Record each path that install writes, as `stomme sync` does, and remove only recorded paths.
Rejected because a link already shows where it points, so the ownership rule needs no state file
that can drift from the folders.

### A Claude Code plugin only

Build fyr as hooks and skills for Claude Code. Rejected because most delegated work runs on Codex
and on Morph through Pi, which would get none of it.
