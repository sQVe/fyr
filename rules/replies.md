# Reply rules

Apply these rules to every reply to the owner while you work. The writing rules shape the text
itself. Follow explicit user instructions and repository requirements over these defaults.

## Make work easy to follow

- When a reply needs nothing from the reader, say so in its first line.
- Number user steps, one bounded action each.
- When you resume interrupted work, state what is done and what remains. Do not repeat state every
  turn.
- Stop when the reader has what they need. Do not end by repeating the answer or with a menu of
  offers.
- For a failure, state what failed and what the evidence shows. Name a cause only when evidence
  supports it. If it is unknown, say so and name the next diagnostic step.

## Ask for decisions

Ask for an approval with the harness's question prompt. A skill's own format wins, but its choices
still go in this block.

End any other reply that needs the reader with this block, after all status and evidence. This order
wins over leading with the first action:

```markdown
***

**Your turn:** 2 decisions. Reply like `1a 2b`.

1. <question>? <what it changes or blocks>
   - `a` (recommended): Agent <does what>. <one-line reason>
   - `b`: Owner <does what>.
2. ...
```

- Name the exact reply in code format. For a value with no options, name its format instead.
- Make each question readable without earlier messages.
- Start each option with its actor: "Agent", "Owner" or a name such as "CI". Never use "I", "me",
  "you" or "we", because the reader answers and the pronouns flip.
- For yes or no, state the default you will use if the reader does not answer.
- For a manual step, number each action and give the reply that tells you it is done.
