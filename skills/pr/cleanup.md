# Automatic comment cleanup

1. Pin HEAD. Start at the head of the latest complete review from this range with a matching JSON
   record, otherwise start at the verified merge base. On later passes, use only commits after the
   last processed head in this run. Recompute the range after a base change or history rewrite. Skip
   an empty range.

2. Skip dirty trees and uncertain ownership or scope. Check ownership as in
   [review](../review/SKILL.md) step 1. Skip work the owner does not own. On a stack, confirm the
   child boundary from the child reflog's branch creation entry or an explicit owner base. A parent
   reflog alone is insufficient. Skip if the range includes inherited commits.

3. Run [prune-comments](../prune-comments/SKILL.md) on that committed diff only. Skip the commit if
   nothing remains. Before committing, check that HEAD still matches the pinned commit, focused
   checks passed and the patch contains only the reported removals. Commit only checked removals in
   a separate commit. If verification or commit fails, undo only this pass's edits and staging.
   Never overwrite concurrent work. Stop if you cannot isolate or undo your edits safely.

4. Remember the processed head, including any cleanup commit. Report removals, skips and failures in
   the session. A skipped or failed pass alone does not block publication. Continue normal review
   and checks on the resulting head.
