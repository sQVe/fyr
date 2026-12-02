# fyr

Read [the development guide](docs/development.md) for local setup and verification.

- Read [the ADR index](docs/adr/README.md) before you change a decision.
- Follow [the writing rules](rules/writing.md) for every document, skill and message.
- Read [the skill authoring guide](docs/skill-authoring.md) before you write or change a skill.

<!-- stomme:start -->
# Shared rules

- Run the full check before finishing changes: `pnpm run check`.
- Format with the `format` script in `package.json`.
- Follow the decisions in [docs/adr](docs/adr/README.md).
- Follow the shared ADRs in [docs/stomme/shared/adr](docs/stomme/shared/adr/README.md).
- Record new decisions in [docs/adr](docs/adr/README.md).
- Edit an ADR in place when its details change.
- Comment only what the code cannot say. Never describe history.
- Document decisions, not features. See [ADR 0001](docs/stomme/shared/adr/0001-documentation-scope.md).
- Read [the general guide](docs/stomme/shared/coding.md).
- Read [the TypeScript guide](docs/stomme/languages/typescript/guide.md).
<!-- stomme:end -->
