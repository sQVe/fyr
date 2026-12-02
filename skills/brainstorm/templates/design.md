# Design template

Fill in the sections as the rounds go on, and keep the open questions current. Leave out a section
that has nothing in it.

```markdown
# <Title>

## Problem

<What is missing or unclear, and who it affects.>

## Decisions

| Decision           | Choice              | Reason            |
| ------------------ | ------------------- | ----------------- |
| <What was decided> | <The option chosen> | <Why this option> |

## Findings

- <A fact from the code, the docs or another project, with its path or link.>

## Approaches

Criteria: <the three to six properties the design must have>.

| Approach | <Criterion 1> | <Criterion 2> | Notes       |
| -------- | ------------- | ------------- | ----------- |
| <Name>   | <Grade>       | <Grade>       | <One line.> |

Recommendation: <The approach, and why.>

Rejected:

- <Name>: <why>. Revisit if <condition>.

## Design

<The agreed approach in a few sentences. Then the parts, how data moves between them, and where they
meet existing code, with paths.>

## Usage

- <Flow>: <the call, command or steps>. Result: <what the caller sees.>

## Structure

- Owner: <the module that owns the concept, with its path, and why>.
- Reuse: <modules or helpers to use, with paths>.
- First: <a refactor that must land before this design, and why>.

## Acceptance criteria

- [ ] <An outcome a reviewer can check.>

## Non-goals

- <What the design leaves out, and why.>

## Dead ends

- <What was tried>: <what was found>. Dropped because <reason>.

## Open risks

- <A risk that may change the design.>

## Open questions

- <A question the next round must answer.>
```
