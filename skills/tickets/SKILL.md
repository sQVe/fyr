---
name: tickets
description:
  Create or update Linear tickets with the `linear` CLI. Routes each ticket, searches for
  duplicates, previews the exact writes and waits for approval. Use it for "file a ticket", "file a
  bug", "add a follow-up ticket", "put this plan in Linear", or "update ENG-123". It does not split
  a design into PR-sized tickets.
---

# Tickets

## When to use

Use this skill for every Linear write: a ticket, an edit, a comment, a relation or a status change.
It needs the `linear` CLI signed in to the workspace. When you are unsure how a command works, read
`linear skill show` or the command's `--help`.

## Hard rules

- Every Linear write waits for the owner to approve a preview of that exact write. A change after
  the approval needs a new preview. An approval to publish a PR never covers a Linear write.
- Change a ticket's status only when the owner asks. Linear moves a ticket to Done when the PR that
  says `Fixes <id>` merges.
- Never guess a team, project, parent or label. Take each one from the owner's words, the parent
  ticket, or the repository's `.linear.toml`. If one is still missing, ask.
- Never create a label.
- In a PR body, write `Fixes <id>` only for the ticket the PR completes, and `References <id>` for
  every other ticket it touches, such as a parent ticket.

## Procedure

1. Collect the tickets to write. For each, settle its team, project, parent and labels as the hard
   rules say. A sub-ticket takes its team and project from its parent unless the owner says
   otherwise.

2. Search for duplicates with `linear issue query --search "<keywords>" --team <team>`, using two or
   three distinct words from the title. For each ticket, note any open ticket that already covers
   it.

3. Draft each ticket.
   - Title: an imperative in sentence case, about 70 characters at most, with no prefix. A bug title
     starts with `Fix`, followed by the symptom.
   - Body: the [ticket template](templates/ticket.md), or the [bug template](templates/bug.md) for a
     defect. Leave out an optional section with nothing to say.
   - For an update, read the ticket first with `linear issue view <id>`, so the edit keeps what the
     owner or others wrote since.

4. Show the preview and ask for approval. Show every write in the order you will make it: the type
   of write, the title, the team, the project, the parent, the labels and the body, plus each
   relation or status change. Name each duplicate candidate from step 2 and say why you still create
   the ticket, or offer to update the existing one instead. For a list of several tickets, one
   approval covers the whole list as shown.

5. Make the approved writes in the shown order, one `linear` command each. Write the body to a file
   in a scratch folder and pass it with `--description-file`. If a write fails, stop and report what
   was written and what was not. Before you retry, search for each ticket by title, so a retry never
   creates a second copy.

6. Report each ticket with its identifier and URL.
