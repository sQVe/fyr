# Reply rules

Apply these rules to every reply to the owner while you work. The writing rules shape the text
itself. Follow explicit user instructions and repository requirements over these defaults.

## Write a reply

Keep only what the owner needs to act or to trust the result.

1. Open with one line: the outcome, or where the work stands.
2. Then what the owner must do, as numbered steps of one action each.
3. In a long reply, group the rest under short headings, such as changes, checks and decisions. Skip
   empty groups.

Cut the rest:

- Aim for 15 lines, plus tables, the "Your turn" block and any shown write.
- Write each bullet as one line. Nest only in the "Your turn" block or a shown write.
- Say what changed for the owner, not how the code works. Link the commit or file for detail.
- Give a reason only when the owner needs it.
- Give each count once, in one place.
- Report what differed from the plan. When every check passed, say so in one line. Keep results
  another rule or skill asks for, one line or row each.
- End without a recap or a menu of offers.

For a failure, state what failed and the evidence. Name a cause only when evidence supports it.
Otherwise say it is unknown and name the next diagnostic step.

On resumed work, state once what is done and what remains.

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

## Ask for approvals

Ask for an approval with the harness's question prompt. Open it with each effect others will see or
that cannot be undone, in plain words, such as "rewrites #42's history", "tells the reviewer their
point is wrong" or "publishes with 2 confirmed findings unfixed". Then show the exact write. Offer
"Publish" and "Change something", with no recommended mark. A real choice inside an approval, such
as ready or draft, is its own option and may carry the recommended mark.

## Ask for choices

Ask any other choice with the harness's question prompt, so the thread shows that it waits for the
owner. A skill's own format wins, but its choices still go in the prompt.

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
