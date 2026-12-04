---
name: tickets
description:
  Create or update Linear tickets with the `linear` CLI. Routes each ticket, searches for
  duplicates, previews the exact writes and waits for approval. Use it for "file a ticket", "file a
  bug", "add a follow-up ticket", "put this plan in Linear", or "update ENG-123". Use `slice` to
  plan an agreed design or resume filing a slice preview.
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
- Never guess a team, project, parent or label. For a new ticket, take each one from the owner's
  words, the parent ticket, or the repository's `.linear.toml`, and ask if one is still missing. For
  an existing ticket, keep its current values unless the owner asks to change one.
- Never create a label.
- In a PR body, write `Fixes <id>` only for the ticket the PR completes, and `References <id>` for
  every other ticket it touches, such as a parent ticket.

## Procedure

1. Collect the writes. Read each existing ticket a write touches with `linear issue view <id>`, so
   an edit keeps what the owner or others wrote since. For each new ticket, settle its team,
   project, parent and labels as the hard rules say. A sub-ticket takes its team and project from
   its parent unless the owner says otherwise.

2. Search for duplicates with `linear issue query --search "<keywords>" --team <team>`, using two or
   three distinct words from the title. For each ticket, note any open ticket that already covers
   it. Read any issue chosen for reuse and update the proposed writes with its ID.

3. Check relations after settling reuse. Read existing links with `linear issue relation list <id>`
   and leave out relations already present. Before proposing `A blocks B`, check whether `B` already
   reaches `A` through `blocks` links. Account for earlier proposed relation changes and follow
   existing links beyond the plan. If a cycle exists, show the chain and settle the plan with the
   owner before asking for write approval. If any needed links cannot be read, report the gap and
   stop.

4. Draft each ticket.
   - Title: an imperative in sentence case, about 70 characters at most, with no prefix. A bug title
     starts with `Fix`, followed by the symptom.
   - Body: the [ticket template](templates/ticket.md), or the [bug template](templates/bug.md) for a
     defect. Leave out an optional section with nothing to say.

5. If there are no writes to make, report what already exists and stop. Otherwise show the preview
   and ask for approval. Show every write in the order you will make it: the type of write, the
   title, the team, the project, the parent, the labels and the body, plus each relation or status
   change. Name the identifier of every existing ticket a write changes. Name each parent and both
   endpoints of each relation by ID or by a unique preview reference on an earlier create in the
   same batch. Give each relation's direction. Name each duplicate candidate and say why you still
   create the ticket, or offer to update the existing one instead. If the owner changes a reuse
   choice, check relations again with the revised IDs and show a new preview. For a list of several
   tickets, one approval covers the whole list as shown.

6. Make the approved writes in the shown order, one `linear` command each, with `--no-input` so a
   missing value fails instead of prompting. Write a body to a file in a scratch folder: pass a
   ticket body with `--description-file` and a comment with `--body-file`. A relation or status
   change has no body. Record the ID each approved create returns. Use that ID wherever a later
   write names the preview reference, including the `--parent` on a child create.

7. If a write fails or its result is lost, stop and report what was written and what was not. Before
   you retry, find out which writes landed. For a create, search by the approved title and body.
   Reuse an ID only when the evidence ties it to the attempted create. Matching text alone is
   insufficient because an older ticket can match. Hold child creates and relations that use the
   preview reference until the ID is known. For a relation, list relations from the first issue in
   the approved write. Check the other issue and the approved direction. For other writes, read the
   ticket back with `linear issue view <id>`. Retry only the writes that did not land. If you cannot
   tell whether one landed, ask.

8. Report each ticket with its identifier and URL.
