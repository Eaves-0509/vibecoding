# Apple Login Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Make `/login` visually consistent with the Apple-inspired VibePort home page while retaining authentication behavior.

**Architecture:** Keep `app/(portal)/login/page.js` as the single client component and its current API calls. Update its page markers and product context markup, then isolate the visual work under the existing auth selectors in `app/(portal)/portal.css`.

**Tech Stack:** Next.js App Router, React 19, lucide-react, vanilla CSS.

## Global Constraints

- Do not modify authentication APIs or redirects.
- Preserve login, registration, OAuth, verification, password reset, error, loading, and mobile states.
- Use system typography, restrained translucent material, transform/opacity interaction feedback, and reduced-motion support.

---

### Task 1: Define the UI contract test

**Files:**
- Modify: `scripts/test-frontend-skeleton.js`

- [ ] Add an assertion that the login page exports the `auth-apple-shell` marker.
- [ ] Run `npm.cmd run test:frontend-skeleton` and confirm it fails because the marker does not exist yet.

### Task 2: Add the Apple login surface

**Files:**
- Modify: `app/(portal)/login/page.js`
- Modify: `app/(portal)/portal.css`

- [ ] Add the `auth-apple-shell` marker and a read-only workbench snapshot to the existing context panel.
- [ ] Replace auth-only spacing, borders, typography, buttons, and responsive rules with the shared Apple-style visual language.
- [ ] Preserve every existing form element, handler, API call, and conditional state.

### Task 3: Verify behavior and source contract

**Files:**
- Test: `scripts/test-frontend-skeleton.js`

- [ ] Run `npm.cmd run test:frontend-skeleton` and confirm the new marker test passes.
- [ ] Run `npm.cmd run lint` and resolve route-local lint failures.
- [ ] Request `/login` from the active local server and confirm a 200 response with the new page marker.
