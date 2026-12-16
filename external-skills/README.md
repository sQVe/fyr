# External skills

`fyr install` links each folder here beside fyr's own skills. Each one is a copy of a skill that
another project publishes, with its license. Change a copy only to fix a defect that harms the
owner, and list the change here.

| Skill                       | Source                                                     | Version  |
| --------------------------- | ---------------------------------------------------------- | -------- |
| `open-code-review-delegate` | `alibaba/open-code-review`, `skills/` folder of the source | v1.14.14 |

Changes to `open-code-review-delegate`: the command examples put paths and refs in single quotes,
and step 3 tells the agent to do so, because otherwise a file or branch name can run a shell
command. The examples also use `--`, `--literal-pathspecs` and a `./` prefix, so no name is read as
an option or a pattern. A notice under the title of `SKILL.md` says that the copy is modified.

To update a copy, replace its files with the files of the new release tag, make each listed change
again unless upstream fixed it, and change the version here. `open-code-review-delegate` needs the
`ocr` command, which `fyr install` does not install.
