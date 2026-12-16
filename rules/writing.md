---
trigger: always_on
---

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

## Cut what adds nothing

- Remove filler, repetition, and meaningless adverbs. Keep at most one hedge per sentence.
- State the point directly. Avoid "not just X, but Y", forced groups of three, and comparisons
  between things that do not share a useful scale.
- Name sources for attributed claims. Do not invent sources, measurements, or certainty.
- Never add a `Co-Authored-By` trailer for an AI agent, or a "Generated with" line, to a commit or
  pull request.
- Do not repeat earlier messages unless something changed or the reader needs a short reminder.

## Keep formatting useful

- Use headings only when they help readers find information. Use sentence case.
- Use a table when three or more items share the same fields, such as findings with a status or
  choices with an alternative. Keep cells to a few words. Use a list for fewer items, or for items
  with no shared fields.
- Use numbered lists for steps.
- Use bold sparingly. Avoid bold labels that repeat the text beside them.
- Use straight quotes. Avoid decorative emojis, em dashes, and arrow chains in prose. Split a
  sentence instead of replacing an em dash with another separator.
- Use colons before lists or examples, not to join unrelated thoughts.
- Tag every code block with a language.

## Link commits and code on GitHub

In text that GitHub renders, such as a pull request, a comment or a commit message:

- Write a commit SHA bare, with at least 7 characters, never in a code span. GitHub links it. Write
  a range as `<sha>...<sha>`, and a commit in another repository as `owner/repo@<sha>`.
- Cite code with a bare permalink to a pushed commit, from
  `gh browse <path>:<start>-<end> --commit=<sha> -R <owner>/<repo> -n`, with `<path>` from the
  repository root. GitHub shows the lines inline only when the URL has the full SHA, is not inside
  `[text](url)`, and points to the repository of the comment.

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
