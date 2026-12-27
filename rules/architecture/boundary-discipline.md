---
name: principle-boundary-discipline
description: "Apply when wiring validation, error handling, or framework adapters. Concentrate guards at system boundaries (CLI, config, network, external APIs); trust internal types and keep business logic in pure functions."
paths:
  - "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"
  - "**/*.{py,pyw,clj,cljs,cljc}"
  - "**/*.{java,kt,kts,scala,c,h,cpp,hpp,cc,cxx}"
  - "**/*.{cs,fs,fsx,go,rs,zig,swift,m,mm}"
  - "**/*.{rb,php,lua,ex,exs,erl,hrl,hs,ml,mli,dart}"
  - "**/*.{sh,bash,zsh,vue,svelte,astro}"
---

# Boundary Discipline

Validate, narrow types, and handle errors where data crosses a system boundary (CLI args, config files, external APIs, network). Inside, trust the types: no re-validation and no redundant nil checks. Parse raw data into domain types at the boundary, and keep transport and framework types out of the public surface. Business logic lives in pure functions with no framework dependencies. The shell that calls them is thin.

Two tests. Is this data crossing a boundary right now? If not, the validation is redundant. Can this be a pure function the shell just calls? If yes, extract it.
