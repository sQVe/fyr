---
name: huddle
description:
  Ask other models for a second opinion on a design, plan or question. Use it for "huddle", "discuss
  this with Fable & Astra", or a request for a second opinion. Use `review` for code review.
---

# Huddle

## Hard rules

- Keep the huddle read-only. Report its advice to the owner.
- Run a second round only when the evidence leaves a disagreement open. Stop after two rounds.

## Procedure

1. State the question and gather the context the members need. Include the owner's decisions,
   relevant files or commits, and any approaches and criteria under discussion. Ask the owner if the
   question cannot be determined from the thread.

2. Use the models the owner names. Otherwise choose one member per available model family, including
   your own family. For each member, use the huddle role for its family from the model rules. Follow
   those rules for effort, model availability and fallbacks. If the harness cannot start helpers or
   no member can run, report why and stop.

3. Start the members in parallel. Give each the full [member brief](briefs/member.md), the question
   and the same context. In the first round, let each member answer independently.

4. As each answer arrives, check its claims against the code or other source evidence while the
   others run. If a member fails or returns nothing usable, start it once more. If it fails again,
   count it as a member without an answer.

5. When every member has answered or failed, compare the answers. If a disagreement remains after
   checking the evidence, give the members the open point, the competing reasons and what you
   checked. Send these with the brief, question and context for the second round. Check those
   answers the same way.

6. Report each member's view, where they agree or disagree and what you recommend. Explain what the
   evidence settled. State which members could not run or return an answer, and record the models
   and any fallbacks as the model rules require.
