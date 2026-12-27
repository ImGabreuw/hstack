---
paths:
  - "**/*.{css,pcss}"
  - "**/*.{tsx,jsx,vue,svelte,astro,html,mdx}"
---

# Tailwind CSS 4

Applies when the project depends on `tailwindcss` 4. Check `package.json` first; in a v3 project, follow v3.

A class Tailwind does not know produces no CSS and no error. When in doubt, compile it or inspect the element.

## Configure in CSS

| Do | Don't |
| --- | --- |
| `@import "tailwindcss";` | `@tailwind base/components/utilities` |
| Define tokens in `@theme` | Add a `tailwind.config.js` (not auto-detected; legacy configs need `@config`) |
| `@theme inline` when a token points to another variable, as with `.dark` overrides | Plain `@theme` with `var()` references |
| `@utility name { … }` for custom utilities | `@layer utilities { .name { … } }` |
| `@custom-variant` for class-based dark mode and other variants | Hand-written selectors that repeat a variant |
| `@reference` before `@apply` in CSS modules and component `<style>` | `@import` the whole framework again there |
| `@source` for classes in packages outside automatic detection | Assume every workspace package is scanned |

## Write classes

| Do | Don't | Why |
| --- | --- | --- |
| Map values to complete class names | `` `bg-${color}-500` `` | Source is scanned as text |
| `bg-black/50` | `bg-opacity-50`, `text-opacity-50` | Removed; they emit nothing |
| `bg-(--brand)` | `bg-[--brand]` | Emits `background-color: --brand`, which is invalid |
| `max-h-125` | `max-h-[500px]` | Use the scale when a step matches |
| Theme tokens: `bg-card`, `text-muted-foreground` | Raw palette or hex when a token exists | Keeps dark mode and theming |
| `outline-hidden` to replace the focus outline with a ring | `outline-none` | Only `outline-hidden` keeps an outline in forced-colors mode |
| `ring-3` for a 3px ring, with an explicit color | Bare `ring` expecting the v3 3px blue ring | Now 1px `currentColor` |
| `border border-border` | Bare `border` expecting gray | Default color is `currentColor` |
| `shrink-0`, `grow`, `text-ellipsis`, `wrap-break-word`, `flex!` | `flex-shrink-0`, `flex-grow`, `overflow-ellipsis`, `break-words`, `!flex` | Legacy aliases |
| `flex flex-col gap-4` | `space-y-4` on lists that wrap, reorder, or hide items | `gap` does not depend on sibling order |
| `size-4` | `w-4 h-4` | One value |
| `bg-linear-to-r` | `bg-gradient-to-r` | Renamed |

Renamed scales: v3 `shadow-sm`, `rounded-sm`, `blur-sm` are v4 `*-xs`, and v3 bare `shadow`, `rounded`, `blur` are v4 `*-sm`. Both names exist, so a ported class renders with a different value and no warning.

## Behavior to design around

- `hover:` applies only on devices that support hover. Never make an action reachable by hover alone.
- `translate-*`, `scale-*` and `rotate-*` set their own CSS properties, not `transform`. Use `transition-transform`, not `transition-[transform]`.
- Stacked variants apply left to right: `*:first:pt-0`.
- Prefer `@container` with `@md:` when layout depends on the parent's width rather than the viewport.

## Avoid duplication

- A class list repeated across components becomes a component. Use a shared constant only when the elements differ.
- Merge conditional or caller-supplied classes with the project's `cn` helper. String concatenation leaves conflicts such as `p-2 p-4` unresolved.
- Use `@apply` for markup you don't control, not to shorten JSX.
