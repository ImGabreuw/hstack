---
paths:
  - "skills/**"
---

# Skills maintenance

- Use skills for situational knowledge or reusable tasks. Place each at `skills/<name>/SKILL.md` in the hstack repository.
- Describe what the skill does and when to use it. Automatic selection is not guaranteed.
- A principle guides decisions; a convention defines a shared pattern; a constraint limits solutions; a procedure defines steps. Rules and skills can contain any of these.
- Leave `disable-model-invocation` unset for automatic selection; set it only for explicit invocation or deliberate orchestration.
- Omit `model: inherit`. Set `effort` only with `context: fork` when the subagent needs a specific level.
- Keep instructions focused and references resolvable.
