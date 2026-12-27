# Decision history

- Use Git commits and GitHub PRs as the durable record of decisions. Do not create separate decision logs or ADRs by default.
- Apply [technical-writing](../../skills/technical-writing/SKILL.md) when writing commit messages, PR descriptions, or PR comments.
- Keep commits focused. Describe the change in the subject and explain its motivation, constraints, or trade-offs in the body when they matter.
- In the PR description, state the problem, resulting behavior, significant decisions, and verification. Include rejected alternatives and their reasons when they affect future work.
- Record relevant review decisions in the PR body or discussion. Keep the description consistent with the final diff after review. Distinguish proposals from accepted decisions and link supporting evidence when useful.
- Leave merging to the human reviewer. Do not push directly to the default branch.
- Use [how](../../skills/how/SKILL.md) for current behavior and [why](../../skills/why/SKILL.md) for historical rationale. Consult only relevant records.
