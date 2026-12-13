---
name: tickets
description: >-
  Create or update Linear tickets: file a ticket or a bug, add a follow-up, or edit one such as
  ENG-123. To plan tickets from a design or file a slice preview, use `slice`.
---

# Tickets

## When to use

Use this skill for every Linear write: a ticket, an edit, a comment, a relation or a status change.
It needs the `linear` CLI signed in to the workspace. When you are unsure how a command works, read
`linear skill show` or the command's `--help`.

## Hard rules

- Change a ticket's status only when the owner asks. Linear moves a ticket to Done when the PR that
  says `Fixes <id>` merges.
- Never guess a team, project, parent or label. For a new ticket, take each one from the owner's
  words, the parent ticket, or the repository's `.linear.toml`, and ask if one is still missing. For
  an existing ticket, keep its current values unless the owner asks to change one.
- Never create a label.

## Procedure

1. Collect the writes. Read each existing ticket a write touches with
   `linear issue view <id> --json`, so an edit keeps the exact text the owner or others wrote since.
   For each new ticket, settle its team, project, parent and labels as the hard rules say. A
   sub-ticket takes its team and project from its parent unless the owner says otherwise. When the
   owner names an issue template, find its ID with
   `linear template list --team <team> --type issue`, read it with `linear template view <id>`, and
   copy the fields it fills in into the draft. When more than one template has that name, ask which
   one.

2. Search for duplicates with `linear issue query --search "<keywords>" --team <team> --limit all`
   (add `--project <project>` when settled), using two or three distinct words from the title. Read
   each likely match as step 1 does. When an open ticket in the settled project already covers a new
   ticket, skip the create and use that ticket's ID wherever the writes name it. Change that ticket
   only when the owner asked for the change. Note each near match you still create a ticket next to.

3. Check relations after settling reuse. Read existing links with `linear issue relation list <id>`
   and leave out relations already present. Before proposing `A blocks B`, check whether `B` already
   reaches `A` through `blocks` links. Account for earlier proposed relation changes and follow
   existing links beyond the plan. If a cycle exists, show the chain and ask the owner how to break
   it. If any needed links cannot be read, report the gap and stop.

4. Draft each ticket.
   - Title: an imperative in sentence case, about 70 characters at most, with no prefix. A bug title
     starts with `Fix`, followed by the symptom.
   - Body: the named issue template's sections, else the [ticket template](templates/ticket.md), or
     the [bug template](templates/bug.md) for a defect. Leave out an optional section with nothing
     to say.
   - Edit: start from the title and `description` that step 1 read, and change only what the owner
     asked. Leave the description out of the command when it does not change.

5. If there are no writes to make, report what already exists as step 8 does, and stop. Otherwise
   order the writes: creates with parents before children, then edits, then comments and relations.
   Name each parent and both endpoints of each relation by ID or by a unique plan reference on an
   earlier create in the same batch.

6. Make the writes in that order, one `linear` command each, with `--no-input` so a missing value
   fails instead of prompting. On a create, pass `--no-use-default-template` and never `--template`,
   so only the drafted fields land. Write a body to a file in a scratch folder: pass a ticket body
   with `--description-file` and a comment with `--body-file`. A relation or status change has no
   body. The CLI treats an empty description file as no change. To clear a description, pass
   `--description ""` and read the ticket back to see that it is empty. On an edit, change labels
   with `--add-label` and `--remove-label`. Record the ID each create returns. Use that ID wherever
   a later write names the plan reference, including the `--parent` on a child create.

7. If a write fails or its result is lost, stop and report what was written and what was not. Before
   you retry, find out which writes landed. For a create, search by the title and body with
   `--team <team> --limit all`. Reuse an ID only when the evidence ties it to the attempted create.
   Matching text alone is insufficient because an older ticket can match. Hold child creates,
   comments and relations that use the plan reference until the ID is known. For a relation, list
   relations from the first issue in the write. Check the other issue and the direction. For other
   writes, read the ticket back as step 1 does and compare the raw fields with the intended text,
   after you trim the trailing whitespace the CLI strips from a file. Count a comment only when it
   was created after the attempt started. Retry only the writes that did not land. If you cannot
   tell whether one landed, ask.

8. Report every write: each created or changed ticket with its identifier, URL and title, each
   comment with its ticket's identifier, each relation with both endpoints and its direction, and
   each status change with the old and new status. Name each ticket step 2 used in place of a
   create, with its parent, and each near match and why you still created the ticket.
