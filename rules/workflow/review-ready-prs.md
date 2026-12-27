# Review-ready PRs

- Before opening a GitHub pull request (`gh pr create` or any equivalent), run the [make-pr-easy-to-review](../../skills/make-pr-easy-to-review/SKILL.md) skill on the branch.
- Apply its reviewer guidance: a TL;DR that matches the diff, core files separated from mechanical or generated ones, risky behavior changes called out, and test coverage stated.
- Skip history rewriting. The PR is not open yet, so there is no remote history to protect, but any reordering still needs the skill's tree-identity check before push.
- Keep the PR description consistent with the final diff. Follow [decision-history](decision-history.md) for what the description records.
