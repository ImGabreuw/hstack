# Review the code, then prepare the PR

Before opening a GitHub pull request (`gh pr create` or any equivalent), do both steps in order. Opening a PR is a request to run them, including the reviewer subagents.

## 1. Review the code

Run, in parallel, every reviewer subagent that matches the branch diff:

| The diff includes | Subagent |
|---|---|
| Any code | `reviewer-code` |
| `.ts`, `.tsx`, `.js`, `.jsx` | `reviewer-typescript` |
| React components or hooks | `reviewer-react` |
| CSS or Tailwind class names | `reviewer-tailwind` |
| Tests, or behavior that needs them | `reviewer-tests` |
| Auth, user input, secrets, or sensitive data | `reviewer-security` |
| Error handling, fallbacks, retries | `reviewer-error-handling` |
| New or changed types | `reviewer-type-design` |
| New or changed code comments | `reviewer-comments` |

Skip this step when the diff has no code, such as a docs-only change.

Verify each finding against the code. Fix the confirmed ones and rerun the checks. Record why you rejected or deferred the others.

## 2. Prepare the PR

- Run the [make-pr-easy-to-review](../../skills/make-pr-easy-to-review/SKILL.md) skill on the branch, after the review fixes.
- Apply its reviewer guidance: a TL;DR that matches the diff, core files separated from mechanical or generated ones, risky behavior changes called out, and test coverage stated.
- In the description, name the reviewers that ran and the findings left open.
- Skip history rewriting. The PR is not open yet, so there is no remote history to protect, but any reordering still needs the skill's tree-identity check before push.
- Keep the PR description consistent with the final diff. Follow [decision-history](decision-history.md) for what the description records.
