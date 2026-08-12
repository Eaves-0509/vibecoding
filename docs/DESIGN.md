---
name: Precision Workspace
colors:
  surface: '#f6faf6'
  surface-dim: '#d6dbd7'
  surface-bright: '#f6faf6'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#f0f5f0'
  surface-container: '#eaefeb'
  surface-container-high: '#e5e9e5'
  surface-container-highest: '#dfe4df'
  on-surface: '#181d1a'
  on-surface-variant: '#3e4944'
  inverse-surface: '#2c322f'
  inverse-on-surface: '#edf2ed'
  outline: '#6e7a74'
  outline-variant: '#bdc9c2'
  surface-tint: '#006c52'
  primary: '#00644c'
  on-primary: '#ffffff'
  primary-container: '#087f62'
  on-primary-container: '#d0ffeb'
  inverse-primary: '#78d8b6'
  secondary: '#54615d'
  on-secondary: '#ffffff'
  secondary-container: '#d8e6e0'
  on-secondary-container: '#5a6763'
  tertiary: '#8e4036'
  on-tertiary: '#ffffff'
  tertiary-container: '#ac574c'
  on-tertiary-container: '#fff2f0'
  error: '#ba1a1a'
  on-error: '#ffffff'
  error-container: '#ffdad6'
  on-error-container: '#93000a'
  primary-fixed: '#94f5d2'
  primary-fixed-dim: '#78d8b6'
  on-primary-fixed: '#002117'
  on-primary-fixed-variant: '#00513d'
  secondary-fixed: '#d8e6e0'
  secondary-fixed-dim: '#bccac5'
  on-secondary-fixed: '#121e1b'
  on-secondary-fixed-variant: '#3d4946'
  tertiary-fixed: '#ffdad5'
  tertiary-fixed-dim: '#ffb4a9'
  on-tertiary-fixed: '#3e0403'
  on-tertiary-fixed-variant: '#782f27'
  background: '#f6faf6'
  on-background: '#181d1a'
  surface-variant: '#dfe4df'
typography:
  h1:
    fontFamily: Geist
    fontSize: 30px
    fontWeight: '600'
    lineHeight: 38px
    letterSpacing: -0.02em
  h2:
    fontFamily: Geist
    fontSize: 24px
    fontWeight: '600'
    lineHeight: 32px
    letterSpacing: -0.01em
  h3:
    fontFamily: Geist
    fontSize: 18px
    fontWeight: '500'
    lineHeight: 26px
  body-lg:
    fontFamily: Geist
    fontSize: 16px
    fontWeight: '400'
    lineHeight: 24px
  body-md:
    fontFamily: Geist
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
  body-sm:
    fontFamily: Geist
    fontSize: 13px
    fontWeight: '400'
    lineHeight: 18px
  mono-label:
    fontFamily: JetBrains Mono
    fontSize: 12px
    fontWeight: '500'
    lineHeight: 16px
    letterSpacing: 0.02em
  mono-data:
    fontFamily: JetBrains Mono
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
  h1-mobile:
    fontFamily: Geist
    fontSize: 24px
    fontWeight: '600'
    lineHeight: 32px
rounded:
  sm: 0.125rem
  DEFAULT: 0.25rem
  md: 0.375rem
  lg: 0.5rem
  xl: 0.75rem
  full: 9999px
spacing:
  base: 4px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 40px
  gutter: 16px
  sidebar_width: 240px
---

## Brand & Style

This design system is built for high-performance operational environments where clarity, speed of recognition, and technical rigor are paramount. The aesthetic merges the utility of developer tools with the sobriety of a financial terminal.

The style is **Minimalist / Professional**, characterized by:
- **Restraint:** No unnecessary ornamentation, gradients, or shadows.
- **Precision:** Tight alignment and thin 1px borders to define information boundaries.
- **Operational Calm:** A neutral canvas with deliberate, high-contrast hits of color for functional status and primary actions.
- **Technical Atmosphere:** Monospaced accents for data-heavy views to signify accuracy and systematic processing.

## Colors

The palette is anchored in deep "Ink" tones and "Forest" teals, providing a sophisticated alternative to standard blue-based enterprise software.

- **Foundations:** Use the Canvas color for the base application background. Use Surface White for cards, tables, and content modules to create clear separation.
- **Typography:** Primary Ink is used for all main headings and primary body text. Secondary Text is reserved for labels and metadata.
- **Functional Accents:** 
    - **Teal:** Reserved for primary success actions and navigational highlights.
    - **Orange:** Specific to credits, payments, and financial commitments.
    - **Blue:** Utilized for informational data points and neutral system updates.
    - **Red:** strictly for destructive actions or critical system errors.
- **Dividers:** Use the 1px Divider color for all borders. No heavy shadows should be used to separate layers; rely on the subtle shift between Canvas and Surface.

## Typography

The typography system prioritizes legibility for both English and Simplified Chinese (SC). 

- **Geist (UI):** Used for all interface elements, navigation, and general body text. It provides a clean, neutral "Neo-Grotesk" feel that feels modern and precise.
- **JetBrains Mono (Data):** Used for IDs, timestamps, financial figures, and technical metadata. This font signals to the user that the information is "system-generated" and exact.
- **Chinese Support:** For Simplified Chinese characters, Geist should fall back to standard high-quality system sans-serifs (PingFang SC) while maintaining the defined weight and line-height ratios.

## Layout & Spacing

This design system uses a **systematic fixed-grid** approach for information density.

- **Grid Model:** 12-column grid for desktop with 16px gutters and 24px outer margins.
- **Sidebar:** A persistent sidebar (240px) uses the Primary Ink (#14201D) background for high-contrast navigation.
- **Density:** Spacing is tight (4px increments) to allow for high information density, typical of professional dashboards. 
- **Adaptivity:** 
    - **Desktop (>1024px):** Full multi-pane view with sidebar.
    - **Tablet (768px - 1023px):** Sidebar collapses to icons or a drawer; margins reduce to 16px.
    - **Mobile (<767px):** Single column layout; headers stack; 12px horizontal margins.

## Elevation & Depth

Depth is primarily established through **Tonal Layering** rather than shadows.

- **Level 0 (Canvas):** The base background (#F5F7F6).
- **Level 1 (Surface):** The primary workspace layer (#FFFFFF), defined by a 1px border (#DCE5E0).
- **Level 2 (Popovers/Modals):** These are the only elements allowed to have shadows. Use a "Low-Contrast Outline" combined with a soft, neutral, non-blurry ambient shadow: `0px 4px 12px rgba(20, 32, 29, 0.08)`.
- **Level 3 (Overlay):** Full-screen dimming for critical modals should use a 40% opacity of Primary Ink.

## Shapes

The shape language is "Soft" but leans toward the sharper end of the spectrum to maintain a technical feel.

- **Buttons:** 4px radius creates a crisp, professional appearance.
- **Inputs & Row Selections:** 6px radius provides a slight visual distinction from buttons.
- **Dialogs & Modals:** 8px radius softens the most prominent UI components to ensure they feel accessible rather than aggressive.
- **Icons:** Use 1.5px or 2px stroke weights with squared-off ends to match the UI's geometric nature.

## Components

- **Buttons:**
  - **Primary:** Background Teal (#087F62), text White, 4px radius. Hover: Deep Teal (#05634D).
  - **Secondary:** Transparent background, 1px border (#DCE5E0), text Primary Ink.
  - **Ghost:** No border or background unless hovered.
- **Input Fields:**
  - White background, 1px border (#DCE5E0), 6px radius.
  - Focus state: 1px border Teal (#087F62) with a 2px soft teal outer glow.
  - Labels: Use `mono-label` for technical field labels.
- **Data Tables:**
  - Header: `mono-label` text with a subtle Canvas (#F5F7F6) background.
  - Rows: 1px bottom border only. Hover state uses a 1px teal left-accent bar.
- **Chips / Status Badges:**
  - Use the "Soft" background colors (e.g., Soft Teal, Soft Orange) with darkened text of the same hue for high legibility without visual noise.
- **Sidebar Items:**
  - Primary Ink background. Active state uses a subtle teal vertical line on the left and a 10% white overlay on the row.
- **Cards:**
  - 1px border (#DCE5E0), White background, no shadow. Headers should be separated by a internal 1px horizontal divider.