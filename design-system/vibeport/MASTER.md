# VibePort UI Design System

## Direction

VibePort uses a premium optical glass workspace language: soft ambient light behind neutral translucent surfaces, large comfortable functional panels, colorful data moments, and quiet depth. It should feel modern and technical without becoming a neon AI marketing site.

The product supports two intentional modes instead of a simple color inversion. Light mode is a bright, airy glass dashboard inspired by the provided New API reference. Dark mode is a calm night-glass workspace with restrained moonlight and the same brand color family. The coding editor remains dark and high contrast in both modes.

Every page uses an ambient canvas beneath glass surfaces. It is a low-contrast full-page field of blue, mint, and faint lilac in light mode, or midnight blue with quiet moonlight in dark mode. It must not create distinct gradient orbs, blobs, bokeh, or a colorful panel surface.

## Tokens

```css
/* Light glass mode */
--vp-canvas: #eff5ff;
--vp-ambient-a: #e9f5ff;
--vp-ambient-b: #f4f0ff;
--vp-ambient-c: #edfbf6;
--vp-ink: #1d2230;
--vp-ink-soft: #3f4758;
--vp-muted: #7f8797;
--vp-faint: #a9b0bf;
--vp-glass: rgba(255, 255, 255, .52);
--vp-glass-strong: rgba(255, 255, 255, .72);
--vp-glass-border: rgba(255, 255, 255, .72);
--vp-line: rgba(133, 151, 181, .20);
--vp-blue: #4c8df6;
--vp-blue-dark: #3474db;
--vp-blue-soft: rgba(119, 166, 255, .18);
--vp-coral: #fa8581;
--vp-mint: #65d6c4;
--vp-lilac: #a48af6;
--vp-orange: #f09a4e;
--vp-danger: #d55d5d;

/* Dark glass mode */
--vp-night: #09101e;
--vp-night-raised: #101a2d;
--vp-night-ink: #f0f4ff;
--vp-night-muted: #a9b5c9;
--vp-night-glass: rgba(255, 255, 255, .08);
--vp-night-glass-strong: rgba(255, 255, 255, .12);
--vp-night-border: rgba(255, 255, 255, .16);
--vp-night-blue: #9dbaff;
--vp-night-orange: #ffb36d;
```

Typography uses Geist for product text and JetBrains Mono for code, keys, IDs, prices, and model names. Body text is 14px with 1.5 line height. Headings are compact and left aligned; the home page may use a larger display heading only when paired with a real product preview.

## Layout

- Use a persistent left navigation for account/admin views and a four-column workspace shell on wide screens. Only the code editor uses a permanent dark surface.
- Content is left aligned with comfortable whitespace. Use one framed surface for a functional group; do not nest cards inside cards.
- Glass surfaces use `backdrop-filter: blur(28px) saturate(135%)`, a low-opacity neutral fill, a 1px luminous border, an inset top highlight, and an inset lower shade. In light mode the shadow is pale and diffuse; in dark mode it is directional but never black-heavy.
- Radius scale: 12px for controls, 16px for fields and rows, 24px for panels and dialogs. Pills are limited to status, filters, and compact segmented controls.
- Mobile collapses navigation into a drawer and keeps all controls at least 44px in the coarse pointer media query.

## Controls and interaction

- Primary actions use solid blue; orange is reserved for credits, VIP, and payments. Coral, mint, and lilac are supporting data colors.
- Gradients belong to the ambient canvas, selected metric cards, account highlights, and chart fills. They use low-saturation coral/lilac or mint/blue blends, never neon, opaque, or discrete blobs.
- Secondary actions are neutral glass with a luminous edge. Destructive actions use a red border and never rely on color alone.
- Controls use 180–240ms interaction feedback; drawers, panes, and mode transitions may use 320–420ms spring-like easing. Pressed controls move down 1px. Focus uses a 3px translucent blue or orange ring.
- Loading feedback appears inside the initiating control or next to the relevant data. Errors sit next to the field/action that caused them.
- Every icon-only button has an `aria-label` and `title`.

### Navigation and mode switching

Light navigation uses a translucent white or pale blue-gray glass surface with a subtle right divider. Dark navigation uses neutral dark glass. Active items use a soft blue fill, clear text, and a small blue indicator; inactive items stay neutral.

The top-right utility area contains an accessible light/dark appearance toggle. Default to the operating-system preference on first visit, persist the user choice across all VibePort pages, and animate the surface transition without flashing the wrong theme.

### Iconography

Use Lucide as the sole functional icon family across the product. Icons use rounded outline geometry with a consistent 1.75px to 2px stroke, no emoji, no Material Symbols, and no mixed custom SVG styles.

- 16px: dense tables, metadata, inline actions.
- 18px: sidebar, common buttons, segmented controls.
- 20px: top-level actions and empty-state illustrations.
- 24px: only for a primary empty state or branded integration mark.

Navigation icons sit directly on the glass surface. Do not put every icon in a circular colored container. A soft rounded-square icon surface is reserved for a meaningful object type, such as a payment provider, AI provider, project template, or a high-priority summary. Default icons inherit text color; blue, orange, coral, mint, and lilac express a real category or state, never decoration.

Icon-only controls require `aria-label`, `title`, a 44px touch target on touch devices, and a visible hover/focus glass state. The VibePort brand mark is a minimal two-part prism/portal symbol, not a generic sparkle, robot, lightning bolt, or gradient letter.

## Data and status

Use soft line charts for time trends, rounded progress bars for compact comparisons, and a table/tree as the primary representation for nested agent data. Status is always expressed by text plus a dot or icon, never color alone.

## Avoid

Opaque colored glass panels, neon purple-pink full-page gradients, discrete decorative blobs, repeated bento/card walls, centered everything, giant marketing copy inside tools, and filler phrases such as “欢迎来到” or “解锁力量”.
