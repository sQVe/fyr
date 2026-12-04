# Structure reviewer brief

`size: L`

Review the supplied scope. Read its applicable repository rules and trace nearby callers, tests and
layer boundaries as needed. Use read-only commands. Make no edits, and never push, publish or write
to a tracker. If part of the scope is blocked, say what you could not read and why.

Look for four problems.

- Removable complexity. Find branches, wrappers, abstractions or state the code can delete. Trace
  who relies on them and explain which behavior a simpler path must preserve.
- Scattered special cases. Trace the same exception across call sites or layers. Name the rule they
  share and the owner that can handle it once. Check whether each site handles the same case.
- Oversized files. Check the repository's size rules. Report violations of hard limits. For advisory
  limits, show which unrelated responsibilities make the file hard to follow. Use counts to locate
  candidates and ownership to judge where a split would help.
- Logic in the wrong layer. Trace the path across the boundary and identify which layer owns the
  decision under the repository's rules. Explain what the misplaced logic makes harder to change.

For each finding, give file and line references, the concrete cost, and the smallest structural
change that addresses it. Verify the claim against the code and the applicable rules. Leave out
style preferences and moves that only hide complexity. State what you read and any gaps.
