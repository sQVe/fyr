# Slice plan

Use one row per slice in delivery order. Show the parent if the plan uses one. Use `None` when a
slice has no prerequisites. List separately tracked groundwork and say which slice it enables.

```markdown
Design: <saved design path> Parent issue: <existing issue ID or preview label and title, when
applicable>

| Slice                         | Ticket  | Outcome                             | Usable when                    | Acceptance          | Blocked by                                                  |
| ----------------------------- | ------- | ----------------------------------- | ------------------------------ | ------------------- | ----------------------------------------------------------- |
| <label or existing ticket ID> | <title> | <who benefits and what they can do> | <condition for use or rollout> | <observable result> | <label or existing ticket ID and what it provides, or None> |
```
