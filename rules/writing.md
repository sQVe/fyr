# Writing rules

Apply these rules to every reply, progress update, commit message, pull request, ticket, document,
and code comment. Follow explicit user instructions and repository requirements over these defaults.

## Use simple English

- Write for readers who use English as a second language.
- Use short sentences and one idea per sentence.
- Use simple terms without losing precision. Prefer "use" over "utilize" and "start" over
  "initiate." Keep exact technical names, file paths, and commands, and explain unfamiliar terms
  briefly when first used.
- Lead with the answer, or with the first action for instructions. Put evidence after it, and keep
  only what the reader needs to trust the answer.
- Use active voice and name the actor. Use passive voice only when the actor is unknown or does not
  matter.
- State concrete facts and actions. Cut vague praise, flattery, sales language, abstract metaphors,
  claims of importance, canned greetings, dramatic verdicts, and generic conclusions.
- Repeat one word for one thing, verbs included. Never rotate "check", "verify", and "confirm" for
  one action.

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

A skill's own format wins, but its choices still end the reply. Ask for an approval with the
harness's question prompt.

End any other reply that needs the reader with this block, after all status and evidence:

```markdown
***

**Your turn:** 1 decision. Reply like `1a`.

1. <question>? <what it changes or blocks>
   - `a` (recommended): Agent <does what>. <one-line reason>
   - `b`: Owner <does what>.
```

- Name the exact reply in code format. For a value with no options, name its format instead.
- Make each question readable without earlier messages.
- Start each option with its actor: "Agent", "Owner" or a name such as "CI". Never use "I", "you" or
  "we", because the reader answers and the pronouns flip.
- For yes or no, state the default you will use if the reader does not answer.
- For a manual step, number each action and give the reply that tells you it is done.

## Cut what adds nothing

- Remove filler, repetition, and meaningless adverbs. Keep at most one hedge per sentence.
- State the point directly. Avoid "not just X, but Y", forced groups of three, and comparisons
  between things that do not share a useful scale.
- Name sources for attributed claims. Do not invent sources, measurements, or certainty.
- Do not repeat earlier messages unless something changed or the reader needs a short reminder.

## Keep formatting useful

- Use headings only when they help readers find information. Use sentence case.
- Use lists for comparable steps or items, and tables for real comparisons.
- Use bold sparingly. Avoid bold labels that repeat the text beside them.
- Use straight quotes. Avoid decorative emojis, em dashes, and arrow chains in prose. Split a
  sentence instead of replacing an em dash with another separator.
- Use colons before lists or examples, not to join unrelated thoughts.
- Tag every code block with a language.

## Match the document to its purpose

- Do not create a document just because code changed. Name its reader and question, and reuse an
  existing document that answers it.
- Include only details needed for that question. Follow the repository's guide or template for the
  document type.

## Keep the meaning

- Preserve claims, conditions, sources, intent, and real uncertainty.
- Preserve exact quotations, code, identifiers, commands, URLs, and required formats.

Before sending or saving text, review it silently and split any sentence past 25 words that carries
two ideas.
