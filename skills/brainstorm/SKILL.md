---
name: brainstorm
description: >-
  Turn an unclear request or an open design question into an agreed design. Use it when the approach
  is not settled or the user asks for options.
---

# Brainstorm

## When to use

Use this skill when the owner describes something to build and the approach or the requirements are
unclear. Skip it when the owner has already agreed on a design.

## Hard rules

- Until the owner agrees to the design, write only the design file and probes in a scratch folder
  outside the repository: no code, tickets or PRs.
- Ask the owner only about priorities, preferences and constraints. Find facts yourself: read the
  code, run the command, check the data.
- Before you ask the owner or end a turn, save the design with the decisions so far, the findings
  and the open questions, so a later session can resume from it.
- A comment on the design is not agreement. Revise the design and ask again.

## Procedure

1. Pick a short slug for the design. Save the design as `fyr/designs/<slug>.md` inside the folder
   that `git rev-parse --git-common-dir` prints, so every worktree of the clone sees it. If the file
   exists, read it and resume from its open questions. Do not reopen a rejected approach unless its
   condition to revisit holds.

2. Research before you ask. Read the code the request touches and the decision records that cover
   it. Find the module that owns the concept, the helpers and patterns to reuse, and any refactor
   the change needs first. Look at how other projects solved the same problem when the answer is not
   obvious. Hand wide reading to a helper agent when the harness can start one.

3. Ask the owner a few questions whose prerequisites are settled, and present the findings that led
   to them. Hold back a question that depends on an open one, or on a fact you have not found yet.
   Record each answer in the decisions table with its reason. When the owner asks for research or
   questions a premise, answer that first. Keep every answer already given, and ask again only about
   the choices the new facts change.

4. When the requirements are settled, write three to six criteria the design must meet. Trace each
   to a finding or a decision. A criterion that fits any project, such as "maintainable", means this
   step was skipped. Grade two or three approaches against the criteria, recommend one and say why,
   and offer the [council](../council/SKILL.md) when you ask the owner to pick. If the owner
   accepts, ask the council members to grade the approaches against the same criteria on their own.
   Show the grades side by side and update your recommendation if the evidence warrants it.

5. Write the full design in the shape of the [design template](templates/design.md).

6. For a design that is hard to undo, offer a premortem. When the owner accepts, give the design to
   the [council](../council/SKILL.md). Ask the members to assume the design shipped and failed, and
   to say how. If no member can run or answer, write the premortem yourself and say so. Turn each
   credible failure into a question or an open risk in the design.

7. First take each open risk that would change the recommended approach. Write the result that would
   change it, then run the cheapest probe that could show that result. A probe may read, or write in
   a scratch folder outside the repository, and nothing else. Record what it showed in the design.
   When the result changes the approach, revise the whole design and repeat steps 6 and 7 for the
   new approach. When no probe can run or its result does not settle the risk, keep the risk under
   open risks with what would settle it, and name it when you ask.

   Ask the owner to agree to the design or ask for changes, and say that agreeing starts the first
   piece of work. When the owner agrees, write `Agreed: <date>` on the line under the design's
   title, and remove it when a later change reopens a decision. Then report where the design is
   saved, and start the first piece of work unless the owner said to wait.
