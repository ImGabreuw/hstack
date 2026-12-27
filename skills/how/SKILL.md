---
name: how
description: "Explain how existing code works, including runtime flow, subsystem boundaries, ownership, and where a change belongs. Use for /how or questions about behavior and implementation. Use why for historical rationale."
---

# How

Explain the current implementation in the active repository. Keep the investigation read-only.

- Identify the target from the question and conversation. Inspect the relevant entry points, callers, types, and tests. Follow the actual execution path.
- Read the working tree, including uncommitted changes when relevant. Distinguish current behavior from intended or proposed behavior.
- Consult Git commits and GitHub PR diffs only when history helps explain a change. Use [why](../why/SKILL.md) for the recorded motivation.
- Explain the flow, responsibilities, and non-obvious constraints at the level needed to work on the code. Cite file paths and line numbers; mention unverified behavior.

Reuse context already available in the session. Read only what answers the question. Do not delegate by default.
