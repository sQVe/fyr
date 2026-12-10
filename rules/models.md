---
trigger: always_on
---

# Model rules

Apply these rules whenever you start a helper agent. A brief names a size and may list roles. Use
the role the skill selects for that helper. These rules turn the size or role into a model and an
effort.

The models and efforts below are settings the user asked for. The fallbacks and switches below are
the user's standing request. They override a harness default that forbids switching models or that
prefers a native helper. They allow nothing more.

## Names

`Sol`, `Astra` and `Luna` are the newest `gpt-*-sol`, `gpt-*-astra` and `gpt-*-luna`. `Fable`,
`Opus`, `Sonnet` and `Haiku` are the newest `claude-fable-*`, `claude-opus-*`, `claude-sonnet-*` and
`claude-haiku-*`. `Neon` is the newest `gemini-*-neon`. Compare version numbers, so `6.10` is newer
than `6.2`. Search every place that can run the helper, past any short list. Pin the exact ID before
you start the helper. `gpt-*`, `claude-*` and `gemini-*` models are three families.

## Table

A role row wins over a size row. Fable, Astra and Neon run only in the huddle rows or when the user
names them. Never pick any of them for implementation or review.

| Key                    | Model  | Effort | Fallback                |
| ---------------------- | ------ | ------ | ----------------------- |
| `review-finder`        | Sol    | high   | Opus, high              |
| `review-checker`       | Haiku  | high   | Sonnet, then Opus, high |
| `huddle-member-claude` | Fable  | high   | Opus, high              |
| `huddle-member-openai` | Astra  | high   | Sol, high               |
| `huddle-member-gemini` | Neon   | high   | None: skip the member   |
| `implementer`          | Sonnet | high   | Opus, high              |
| size `L`               | Opus   | high   | Sol, high               |
| size `M`               | Sol    | high   | Opus, high              |
| size `S`               | Luna   | low    | Sonnet, low             |

## Choose

1. Model: a model the user named for this request, then the role row, then the size row. Effort: an
   effort the user named, then the row's effort. A named model keeps the row's effort.
2. In a review, a model the user named applies to the finder only.
3. A model the user named wins over this rule. Otherwise review helpers never run `gemini-*`, and a
   `gemini-*` lead's finder runs the table's model. The review finder runs the family your own model
   is not. When you are a `gpt-*` model, the finder runs Opus, with Sol as its fallback.
4. The checker always runs the family the finder does not. When the finder runs a `gemini-*` model,
   the checker runs the `review-checker` row. When the finder runs a `claude-*` model, the checker
   runs Sol, then the `review-checker` row's models in order. In rules 3 and 4, each helper keeps
   its role row's effort, unless the user named one.
5. When the family you need cannot run, use the other family and say in the reply and the report
   that the review lost its independence.
6. The implementer runs your own family, so the review finder runs the other one. When you are a
   `gpt-*` model, the implementer runs Sol in place of the `implementer` row, at its effort, with no
   fallback. When Sol cannot run, build the piece yourself. When you are a `gemini-*` model, the
   implementer runs the `implementer` row.

## When a model cannot run

A place is an account that can run a model, such as a provider instance. The user may hold more than
one account for a provider, and each has its own usage, so a usage limit on one place says nothing
about another.

A model is unavailable when no list offers it, or when the helper fails on usage on every place that
offers its exact ID. After a usage failure, start the same model on the next place that offers it
before you call the model unavailable. This holds when the failure comes partway through a run too:
start the helper again on the next place. A rejected request, such as a wrong option, is your
mistake: fix it and start again. Any other failure is unusable output, which the skill's own rerun
covers.

Try the chosen model. When it is unavailable, start the row's fallback and name it in the reply and
the report. When the row's fallback is "None", skip the helper and say so in the reply and the
report. When the user named the model, stop that helper instead and say which model could not run
and why. Try each model on each place once.

## Record

Label each place and effort "requested". When the harness says every helper ran the requested model
on the first place, with no fallback, write one line that says so and names each model, place and
effort. Otherwise give each helper a table row: role, the model the harness says ran, place, effort,
and any fallback or switch. When the harness returns no model, label the model "requested" too. When
the model that ran differs from the one you asked for, say so before you use the helper's findings.
