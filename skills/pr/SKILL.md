---
name: pr
description:
  Create or update the GitHub pull request for the current branch. Commits the work, makes sure a
  review and the full check cover the head, writes a body that explains the change and its proof,
  previews the exact publication and waits for approval. Use it for "open a PR", "create a pull
  request", "update the PR", "mark the PR ready", or as the last step of a coding task. For review
  comments on an open PR, use `pr-feedback`.
---

# Pull request

## When to use

Use this skill for the branch checked out in your worktree. It needs `gh` signed in.

## Hard rules

- Push, create or edit a PR, or change its draft status only after the owner approves a preview of
  that exact publication. Any change after the approval needs a new preview, unless the owner's
  answer named that exact change.
- Force-push only when the preview shows the force-push.
- Never commit, stash or discard changes that are not part of the task. List them in the report.
- On an update, keep title and body text you did not write in this session. Change only facts that
  are wrong or missing, and show each change in the preview.
- If a push or a PR write fails, stop and report what landed. Read the remote branch and the PR
  before you retry, because a failed write may still have landed.
- Do not merge, wait for CI, or request reviewers.

## Procedure

1. Gather the inputs.
   - The base: the parent branch for a stacked branch, else the repository's default branch, unless
     the owner names one. Find the merge base with it.
   - The open PR for this branch, if any, with
     `gh pr view --json number,title,body,baseRefName,isDraft`.
   - Ticket IDs from the owner's words, the branch name and the commit messages. Read each with its
     tracker's CLI, such as `linear issue view <id>`, and keep its acceptance items as the intent.

2. Commit the task's changes in logical groups, with any release note the repository requires, such
   as a `.changeset` file.

3. Make sure a review covers every commit from the merge base to the head. When none does, run the
   `review` skill on that range, and fix the findings you confirm. A fix after the review counts as
   covered only when it changes nothing beyond its finding. When no `review` skill is installed,
   count the whole range as not reviewed in step 5.

4. Run the repository's full check on the committed head. Note the head commit it ran on and its
   result. After any later commit, run it again.

5. Suggest a status: draft while anything below is open, else ready.
   - The full check failed or did not run on the head.
   - Commits no review covers.
   - A confirmed finding that is not fixed.
   - Acceptance items from step 1 that nothing shows are met.

6. Write the title and the body.
   - Title: follow the repository's convention, such as `feat: ...` in imperative mood.
   - Body: use the repository's PR template when it has one. Otherwise use the
     [body template](templates/body.md). Describe the change as it stands, never the work that led
     to it. Leave out dead ends and attempts that were dropped.
   - Aim for 100 to 200 words, not counting artifacts. Proof is a list: each item names the command
     or scenario and what was observed on the head commit.
   - Tickets: `Fixes <id>` for the ticket the PR completes, `References <id>` for the rest.
   - Artifacts: when a reviewer can see the change, show it, captured from the head commit.
     - A screen change: before and after screenshots.
     - An interaction: one short, silent recording of a scripted run that checks each step.
     - A command, report or generated file: its output, trimmed to what shows the change, in a
       collapsed `<details>` block. Link a long log from the CI run instead.
     - Save images and videos in a scratch folder, never in the branch. Put each in the body as
       `![<what it shows>](<local path>)`.

7. Preview and ask for approval. Show the title, the full body, the base and head branches, the
   draft status, the commits to push, the push command and each artifact file. For an open PR, show
   what changes. Offer to publish as ready, publish as draft, or change something, and mark the
   status from step 5.

8. Publish exactly what was approved.
   - First compare the head, the working tree and the open PR with the preview. If anything changed,
     preview again.
   - Push the branch, then create the PR with `gh pr create --base <base> --body-file <file>`, or
     update it with `gh pr edit`. Write the body to a file in a scratch folder first.
   - Pass `--attach <path>` for each image or video. `gh` uploads it and rewrites the body's local
     path to the uploaded file. It needs `gh` 2.99 or later and push access.

9. Read the PR back with `gh pr view` and compare its title, body, base, head commit and draft
   status with what was approved. Check that no local artifact path is left in the body. Report each
   difference and the PR URL.
