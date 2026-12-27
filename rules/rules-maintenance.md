---
paths:
  - ".claude/rules/**"
---

# Rules maintenance

- Use rules for standing instructions that apply throughout a defined scope.
- Organize rules by purpose: `coding/` for implementation, `architecture/` for software design, `testing/` for tests, and `workflow/` for task execution and verification.
- Scope coding, architecture, and testing rules to relevant file patterns. Use language-independent patterns when appropriate.
- Leave `paths` unset for workflow rules intended for every session.
- Keep rules concise and consistent. Use checks or permissions for enforceable requirements.
