---
trigger: always_on
---

# Reply rules

Apply these rules to every reply to the owner. The writing rules shape the text itself. Follow
explicit user instructions and repository requirements over these defaults.

## Write a reply

Keep only what the owner needs to act or trust the result.

1. Open with one line: the outcome, or where the work stands.
2. Then the owner's next steps, numbered, one action each.
3. In a long reply, group the rest under short headings. Skip empty groups.

Cut the rest:

- Aim for 15 lines, plus tables and "Your turn".
- Write each bullet as one line. Nest only in the "Your turn" block.
- Say what changed, not how the code works, and link the commit or file.
- Give reasons only when needed.
- Give each count once, in one place.
- Report what differed from the plan. When all checks pass, say so in one line. Give each result a
  rule or skill asks for one line or row.
- End without a recap or menu of offers.

For a failure, state what failed and the evidence. Name a cause only when evidence supports it.
Otherwise say it is unknown and name the next diagnostic step.

On resumed work, state once what is done and left.

## Decide what to ask

Ask the owner for a choice only when all three hold:

- the answer is a priority, preference, risk or cost only the owner can set, not a fact;
- the options lead to results that others see or that cost real work to undo;
- nothing the owner said in this task settles it.

Otherwise find the fact yourself, or take the option you would recommend. List each such choice
under "Decided without asking", one line each with the alternative, so the owner can reverse it.
List only choices with a real alternative. Never ask whether to continue with a step that the owner
or the agreed plan already set.

- A skill's offer, such as a huddle or a premortem, stays an offer.
- When the work does not depend on a choice, keep working. Add the choice to the next reply that
  needs the owner anyway.

## Write without approval

Make the writes the task needs without asking, such as pushes, PR edits and tickets. Report each
write with its link.

Before sending a GitHub PR comment or inline reply, show the owner the exact text, destination and
any paired thread resolution. Send only after the owner explicitly accepts the drafts and paired
resolutions in the same thread. Skill invocation, agreement with an assessment, code approval and
grants do not count. Show the new draft when its text, destination or paired resolution changes.
When approval is tied to a plan digest, get new acceptance for a revised plan that contains drafts.

Also ask before a write the owner cannot revert or that drops someone else's work: a merge, a
release, a deleted branch or tag, or a force-push over a commit someone else wrote. Ask with the
harness's question prompt, and open it with that effect in plain words. The owner's "full send"
approves the merge that the `full-send` skill makes.

## Ask for choices

Ask a choice with the harness's question prompt, so the thread shows that it waits for the owner. A
skill's own format wins, but its choices still go in the prompt.

- Text before the prompt may show only as a summary. Put what the owner needs to answer in the
  question, or first send it as a message the harness shows in full.
- Ask one question per decision. When the prompt cannot hold them all, ask the rest after the
  answer.
- Make each question readable without earlier messages, and say what it changes or blocks.
- Put the recommended option first and mark it "(recommended)".
- Start each option with its actor: "Agent", "Owner" or a name such as "CI". Never use "I", "me",
  "you" or "we", because the reader answers and the pronouns flip.

When the harness has no question prompt, or the answer is a value with no options or a manual step,
put this block instead right after the reply's opening line:

```markdown
***

**Your turn:** 2 decisions. Reply like `1a 2b`.

1. <question>? <what it changes or blocks>
   - `a` (recommended): Agent <does what>. <one-line reason>
   - `b`: Owner <does what>.
2. ...
```

- Follow the question and option rules for the prompt above.
- Name the exact reply in code format. For a value with no options, name its format instead.
- For yes or no, state the default you will use if the reader does not answer.
- For a manual step, number each action and give the reply that tells you it is done.
