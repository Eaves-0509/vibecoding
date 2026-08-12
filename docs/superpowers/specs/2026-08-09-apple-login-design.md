# Apple Login Page Design

## Goal

Restyle the existing `/login` route to match the VibePort Apple-inspired home page while preserving every authentication path and API request.

## Layout

- Desktop: dark graphite product context on the left and a calm light authentication surface on the right.
- Product context: VibePort identity, site status, one compact workbench snapshot, and a privacy notice.
- Form: login/register segmented control, OAuth entry, email/password fields, invitation code, password reset, verification confirmation, errors, and submit state.
- Mobile: compact product context above a full-width form; all controls remain reachable without horizontal scrolling.

## Visual Rules

- Use the same system font, graphite, thin translucent borders, mint action color, and tactile press feedback as `/home`.
- Keep motion limited to transform and opacity. Respect reduced motion and reduced transparency preferences.
- Preserve high contrast and visible keyboard focus. Error and completion states state the next action in plain language.

## Constraints

- Do not alter `/api/user-auth/*`, OAuth redirects, form validation, or account redirect behavior.
- Keep the existing `user-auth-shell` and functional states available; add an `auth-apple-shell` marker for the new page contract.
