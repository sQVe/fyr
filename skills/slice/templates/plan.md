# Slice plan

Use one row per slice in delivery order. Show the parent if the plan uses one. When a reused issue
has a different parent, note it on that row. Use `None` when work has no blockers. Omit the work
items section when empty.

```markdown
- Design: <saved design path>, sha256 <digest of the design file that step 1 read>
- Request: "<the owner's words and each answered question, when there is no design>"
- Parent: <issue ID or plan reference and title, when used>

| Slice                        | Ticket  | Outcome                             | Usable when                    | Acceptance          | Blocked by                                                 |
| ---------------------------- | ------- | ----------------------------------- | ------------------------------ | ------------------- | ---------------------------------------------------------- |
| <issue ID or plan reference> | <title> | <who benefits and what they can do> | <condition for use or rollout> | <observable result> | <issue ID or plan reference and what it provides, or None> |

## Work items

- <issue ID or plan reference> <title>, for <enabled slice or parent issue>. <What it delivers and what blocks it.>
```
