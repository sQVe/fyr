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

Code holds only what text cannot guarantee:

- review capture, freshness and coverage;
- PR read-back;
- PR status for the ready gate;
- resumable Linear slice writes.

Everything else is a skill, a rule, or a short brief per role. The brief names its model size and,
where needed, the role keys it can run under, plus its tools, skills and required evidence. The lead
puts the brief's full text in the helper's prompt, so each brief carries the worker rules its role
needs.

### Model sizes

A brief names a size, `S`, `M` or `L`, and may list roles, such as `review-finder`. The council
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
  the agent starts the row's fallback and names it. When the user named the model, the agent stops
  instead. A switch is never silent.
- **Independence:** a review's finder runs the model family the lead does not, and its checker the
  other family, so the checker is not anchored on the finder's model.
- **Orchestrator:** the T3 Code text is its own rule, `rules/t3.md`, which applies only when T3's
  tools exist. It starts every helper through T3 with an exact model and effort, because a native
  helper or an empty model leaves the choice to the harness.

The CLI is how agents reach that code, because every harness, helper agent, hook and CI job can run
a command without setup in each harness, and a skill can name a command exactly. The same holds for
outside services: skills use their CLIs, such as `linear` and `gh`, rather than MCP servers, so one
sign-in on the machine serves every harness, and the previewed command is the exact write. A
read-only `fyr mcp` may come later over the same functions, for status lookups only.

### What fyr does not do

fyr does not orchestrate. It never starts agents, manages panes or delivers messages between them.
The harness does that, and fyr's core never calls a harness's tools directly. Routing to T3 lives in
skill and brief text that a different harness can replace.

A skill's command, such as `gh`, `git`, `linear` or `fyr`, is the default route for every read and
write of an outside service, so the previewed command is the exact write. A harness tool never makes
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
harness loads a folder of rule files, as Claude Code does with `~/.claude/rules`, fyr links each
file. Where it loads one file, as Codex and Pi do, fyr writes the rules between `<!-- fyr:start -->`
and `<!-- fyr:end -->` markers and leaves the owner's own text in that file alone. A habit that
applies to every task, such as how to group commits, is a rule, because agents do not load a skill
for a step they take in passing.

### Install

`fyr install` connects one fyr checkout to every harness folder that exists: each Claude Code
account, each Codex account and `~/.pi/agent`. It links each skill into each Claude Code account's
`skills` folder and into `~/.agents/skills`, which every Codex account and Pi share. It links each
rule file into each Claude Code account's `rules` folder and writes the rules block into
`~/.pi/agent/AGENTS.md` and into the file each Codex account loads. Codex loads `AGENTS.override.md`
when that file holds more than whitespace, else `AGENTS.md`. It also links `~/.local/bin/fyr` to the
checkout's `src/cli.ts`, whether or not a harness folder exists, because skills can name a `fyr`
command only when every harness finds it on `PATH`. The command runs only where `~/.local/bin` is on
the harness's `PATH` with no other `fyr` before it, and `node` is the version `package.json` names
under `engines`, which runs TypeScript directly. The links point at the checkout that runs the
command, so the owner runs it from a checkout that stays on `main`.

- **Accounts:** the owner signs in to a second account of a harness with its own folder, such as
  `~/.claude_work` through `CLAUDE_CONFIG_DIR` or `~/.codex_work` through `CODEX_HOME`. A session in
  that account loads only that folder, so a rule that misses it is absent there, including the
  fallback between accounts. The Claude Code accounts are `CLAUDE_CONFIG_DIR` when it is set, else
  `~/.claude`, plus every folder named `~/.claude` or `~/.claude_<name>`. The Codex accounts follow
  the same pattern with `CODEX_HOME` and `~/.codex`. A naming pattern needs no list that the owner
  must keep in step with their sign-ins. The folder an environment variable names counts as skipped
  when it does not exist; a folder found by name counts only when it exists.

- **Ownership:** fyr owns a link in a skills folder when its real target is inside that checkout's
  `skills/`, a link in a rules folder when its real target is inside `rules/`, and
  `~/.local/bin/fyr` when its real target is inside `src/`. A link to nothing counts as owned only
  when it holds an absolute path without `..` into those folders, the form fyr writes. It keeps no
  record of what it wrote. It removes an owned link whose skill or rule is gone, and never touches
  an entry it does not own.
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
  writing.

### PR status

`fyr pr status [<pr>]` reads one pull request once and prints the facts a ready gate needs, for the
head it read. Without a number it reads the open pull request whose head is the current branch, and
exits 2 when none or several match, so it never picks one for the caller. It ignores a pull request
from a fork, because a fork can use the same branch name and that pull request is never the
caller's. Agents run it before they call a PR ready and before a merge, and they pass the head it
printed to `gh pr merge --match-head-commit`. A gate that reads silence as success passes on a push
that no check has seen yet, so a check that has not reported never counts as passed.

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
  of the three it was. A required check with no report on the head is `missing` and does not pass.
  When the command sees no required check, every check on the head counts, and a head without any
  check is not ready. Its line says that none is visible, not that none exists, because the command
  cannot tell a rule it may not read from a rule that is absent.
- **Bot reviews:** a bot blocks only while it is a requested reviewer, which means its review of the
  head is pending. A bot that reviewed only an earlier head is printed as such and does not block. A
  bot such as Copilot reviews once and never reviews a fix push, so a rule that asked every bot to
  review the head would keep each PR with a fix push from ever reading ready.
- **Verdict:** the PR is ready when it is not a draft, every counted check passed, no bot review is
  pending, no review thread is unresolved, no human's latest review requests changes, and GitHub
  reports the merge state `CLEAN` or `HAS_HOOKS`.
- **Exit codes:** 0 when ready, 1 when not ready, and 2 for bad input, an unknown PR or a failed
  `gh` call. The command prints the message of `gh` and never reports such a failure as not ready.
- **Limits:** the command reads one page of 100 checks, reviews, review requests, threads, branch
  rules and pull requests of a branch. It exits 2 when GitHub holds more, because a partial reading
  could pass the gate. Without a number it needs the branch of the working directory, so it exits 2
  when `GH_REPO` names the repository instead. A commit status that GitHub marks as required
  satisfies every rule of its name, whichever app the rule names.

It prints one fact per line, and a state always comes before a name. Skills and later `fyr pr`
commands read these lines, so a change to them is a change to this ADR:

```text
Head: <sha>
Draft: <yes|no>
Checks: required | Checks: all, no required check is visible
Check: <passed|failed|pending|skipped|neutral|missing> <name>
Bot review: <this-head|earlier-head|pending> <login> | Bot reviews: none
Threads: <count> unresolved
Changes requested by: <login> | Changes requested: none
Merge state: <mergeStateStatus>
Mergeable: <mergeable>
Ready: ready | Ready: not ready: <reason>; <reason>
```

`Check`, `Bot review` and `Changes requested by` repeat, one line per item, sorted as text.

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
call what fyr previews as a command: T3's pull request create pushes the branch, its rerun is not
the previewed `gh run rerun` and selects every failing check when no check is named, its review
always submits, and its issue tools write to the tracker outside the previewed tracker command.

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
