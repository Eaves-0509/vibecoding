# Apple Home Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Build one new Apple-inspired VibePort landing page at `/home` without changing the existing workspace at `/`.

**Architecture:** Add a client page at `app/home/page.js` with local interaction state and a route-local stylesheet at `app/home/home.css`. Reuse existing authentication routes and lucide-react icons; use static product-shaped preview data and no new API.

**Tech Stack:** Next.js App Router, React 19, vanilla CSS, lucide-react.

## Global Constraints

- The current `/` workspace and its business APIs remain unchanged.
- Apple-inspired means restraint, system typography, layered materials, precise spacing, and responsive motion; do not copy Apple trademarks or assets.
- Default to light mode with a deep graphite dark mode stored in `localStorage`.
- All interactive actions need visible feedback and keyboard focus.
- Respect `prefers-reduced-motion` and `prefers-reduced-transparency`.

---

### Task 1: Add the standalone home route

**Files:**
- Create: `app/home/page.js`
- Create: `app/home/home.css`
- Modify: `app/layout.js` only if the route needs metadata changes

**Interfaces:**
- Consumes: existing auth paths `/login`, `/register`, `/`
- Produces: `/home` page with `HomeLanding` component and local theme/input interactions

- [ ] Add the route-local stylesheet import and client state for `darkMode`, `prompt`, `menuOpen`, and `submittedPrompt`.
- [ ] Build the top navigation, hero composer, example prompt chips, workbench preview, capability strip, and footer.
- [ ] Wire `开始创建` and `进入工作区` to `/login` or `/` as appropriate; preserve the prompt in `sessionStorage` before redirect.
- [ ] Add keyboard support for Enter/Shift+Enter, Escape menu close, and a visible focus ring.
- [ ] Add light/dark variables, Apple-like translucent navigation, responsive layout, and reduced motion media queries.

### Task 2: Run focused checks

**Files:**
- Modify: `scripts/test-frontend-skeleton.js` only if the existing route assertion needs the new page included

**Interfaces:**
- Consumes: `/home` implementation from Task 1
- Produces: passing static checks and a manually verified local route

- [ ] Run `npm.cmd run lint` and fix reported route-local issues.
- [ ] Run `npm.cmd run test:frontend-skeleton` and verify existing workspace assertions still pass.
- [ ] Run `npm.cmd run build` to validate App Router compilation.
- [ ] Start `npm.cmd run dev -- --hostname 127.0.0.1 --port 3000` and inspect `/home` at desktop and mobile widths.
- [ ] Verify prompt submission feedback, theme persistence, navigation, no horizontal overflow, and no console errors.
