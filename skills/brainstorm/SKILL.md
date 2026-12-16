---
name: brainstorm
description: >-
  Turn an unclear request or an open design question into an agreed design. Use it when the approach
  is not settled or the user asks for options.
---

# Brainstorm

## Hard rules

- Until the owner agrees to the design, write only the design file and probes in a scratch folder
  outside the repository: no code, tickets or PRs.
- Once the design file is settled, save it with the decisions so far, the findings and the open
  questions before you ask the owner or end a turn, so a later session can resume from it.
- A comment on the design is not agreement. Revise the design and ask again.

## Procedure

1. Skip this skill when the owner agreed to the current design and no design question remains.

   Check `fyr/designs/` inside the folder that `git rev-parse --git-common-dir` prints for an
   existing design on this topic, so every worktree of the clone sees it. If one exists, read it and
   resume from its open questions. If several match, ask the owner which file to use. Do not reopen
   a rejected approach unless its condition to revisit holds.

2. Research before you ask. Read the code the request touches and the decision records that cover
   it. Find the module that owns the concept, the helpers and patterns to reuse, and any refactor
   the change needs first. Look at how other projects solved the same problem when the answer is not
   obvious. Hand wide reading to a helper agent with the full text of the
   [researcher brief](briefs/researcher.md) when the harness can start one.

   A design is hard to undo when saved data, a published interface or a permission depends on it.
   When no saved design covers the topic and the design is not hard to undo, use the short form if
   one or two answers would settle the goal, each open choice and the check that shows it is done.
   Ask those questions with your findings and recommendation, save no design file and skip steps 3
   to 7. Say what the answers start, and end as step 8 does after the owner agrees. When an answer
   opens another question or makes the design hard to undo, use the full form.

   For a new design in the full form, pick a short slug that does not exist in `fyr/designs/` and
   save it as `fyr/designs/<slug>.md`.

3. Ask the owner a few questions whose prerequisites are settled, and present the findings that led
   to them. Hold back a question that depends on an open one, or on a fact you have not found yet.
   Record each answer in the decisions table with its reason. When the owner asks for research or
   questions a premise, answer that first. Keep every answer already given, and ask again only about
   the choices the new facts change.

4. When the requirements are settled, write three to six criteria the design must meet. Trace each
   to a finding or a decision. A criterion that fits any project, such as "maintainable", means this
   step was skipped. Grade two or three approaches against the criteria, recommend one and say why,
   and offer a [huddle](../huddle/SKILL.md) to grade them independently when you ask the owner to
   pick. If the owner accepts, show the grades side by side and update your recommendation if the
   evidence warrants it.

5. Write the full design in the shape of the [design template](templates/design.md).

6. For a design that is hard to undo, offer a premortem through [huddle](../huddle/SKILL.md). If no
   member can run or answer, write the premortem yourself and say so. Turn each credible failure
   into a question or an open risk in the design.

7. First take each open risk that would change the recommended approach. Write the result that would
   change it, then run the cheapest probe that could show that result. A probe may read, or write in
   a scratch folder outside the repository, and nothing else. Record what it showed in the design.
   When the result changes the approach, revise the whole design and repeat steps 6 and 7 for the
   new approach. When no probe can run or its result does not settle the risk, keep the risk under
   open risks with what would settle it, and name it when you ask.

8. Ask the owner to agree to the design or ask for changes. Say that agreeing starts the work, or
   that it starts none when they only asked for advice. When the owner agrees to a saved design, add
   `Agreed: <date>` as the first non-blank line under its title. In the same edit as any later
   change to what any part of the design means, delete that line and ask again.

   Then report the decision and where a saved design is. When the owner said to wait, stop. When
   another skill asked for the design, go back to that skill. When the owner only asked for advice,
   stop. Otherwise size the design by the workflow rules and start the work.
