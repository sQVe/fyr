# Split a large change

1. Count the lines `git diff --numstat <merge base> HEAD` adds and deletes, without tests, docs,
   lockfiles and generated files. Keep one PR at 1,000 or fewer, and when a review report covers the
   range or the branch has an open PR. Under a grant, also keep one PR, because the grant covers one
   branch. Report the count when it is above 1,000.

2. Find parts that each pass the checks alone and show a result of their own. When there are none,
   keep one PR and say why.

3. Put each part on its own branch on top of the part before it, and run the static check and the
   affected tests on each. Keep the original branch until the top part has the same tree.

4. Run the [pr skill](SKILL.md) for each part, lowest first. Before each next part, rebase it onto
   the final head of the part below it.
