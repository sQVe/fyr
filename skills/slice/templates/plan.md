# Slice plan

Use one row per ticket in merge order. Use `None` when a ticket has no prerequisites.

```markdown
Design: <saved design path>

| Slice                         | Ticket  | Acceptance          | Blocked by                                                  |
| ----------------------------- | ------- | ------------------- | ----------------------------------------------------------- |
| <label or existing ticket ID> | <title> | <observable result> | <label or existing ticket ID and what it provides, or None> |
```
