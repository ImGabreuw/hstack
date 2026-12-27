---
name: principle-minimize-reader-load
description: "Apply when reviewing or shaping code that's hard to trace. Count layers between question and answer, and hidden state in the reader's head; collapse one-caller wrappers and shrink mutable scope."
paths:
  - "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"
  - "**/*.{py,pyw,clj,cljs,cljc}"
  - "**/*.{java,kt,kts,scala,c,h,cpp,hpp,cc,cxx}"
  - "**/*.{cs,fs,fsx,go,rs,zig,swift,m,mm}"
  - "**/*.{rb,php,lua,ex,exs,erl,hrl,hs,ml,mli,dart}"
  - "**/*.{sh,bash,zsh,vue,svelte,astro}"
---

# Minimize Reader Load

Reader load is the work a reader must do to understand code. It has two independent axes: layers to trace between the question and the answer, and hidden or mutable state to hold in their head. Guard both.

- Collapse layers that only forward: wrappers with one caller, adapters with no second implementation, pass-through methods. Inline them.
- Shrink state scope: returns over mutations, locals over fields, fields over module state, module state over globals. Derive instead of sync.
- Name an invariant once at the boundary, not in every consumer.

The test: can a new reader answer "where does X come from?" and "what can change X?" in under 30 seconds? If not, cut layers or cut state.
