# External skills

`fyr install` links each folder here beside fyr's own skills. Each one is a copy of a skill that
another project publishes, with its license. Change a copy only to fix a defect that harms the
owner, and list the change here.

| Skill                       | Source                                                     | Version  |
| --------------------------- | ---------------------------------------------------------- | -------- |
| `open-code-review-delegate` | `alibaba/open-code-review`, `skills/` folder of the source | v1.14.14 |

Changes to `open-code-review-delegate`: the command examples put paths in single quotes, and step 3
tells the agent to do so, because upstream's double quotes let a file name run a shell command.

To update a copy, replace its files with the files of the new release tag, make each listed change
again unless upstream fixed it, and change the version here. `open-code-review-delegate` needs the
`ocr` command, which `fyr install` does not install.
