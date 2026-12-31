---
name: Clip Insights
description: Website, web app and YouTube study panel
colors:
  primary: '#4054ed'
  primary-hover: '#3042d1'
  secondary: '#e9ecff'
  background: '#ffffff'
  foreground: '#191b24'
  muted: '#f3f4f8'
  muted-foreground: '#585b68'
  border: '#e3e5ec'
  destructive: '#c42a2a'
  warning: '#8f5600'
  success: '#1a7348'
  highlight: '#ffeb96'
  starlight: '#ffdc86'
  dark-background: '#0f1117'
  dark-foreground: '#e8eaf2'
  dark-primary: '#8c97ff'
  dark-primary-foreground: '#0b0d14'
  dark-card: '#161922'
  dark-border: '#2b2f3d'
  ci-accent: '#4255ff'
  ci-surface: '#fffefa'
  ci-ink: '#202331'
  ci-line: '#deded9'
typography:
  display:
    fontFamily: Inter, Arial, sans-serif
    fontSize: clamp(52px, 4.65vw, 70px)
    fontWeight: 600
    lineHeight: 1.06
    letterSpacing: -0.055em
  emphasis:
    fontFamily: Newsreader, Georgia, serif
    fontSize: 1.1em
    fontWeight: 500
    lineHeight: 0.85
    letterSpacing: -0.04em
  headline:
    fontFamily: Inter, Arial, sans-serif
    fontSize: clamp(32px, 3.5vw, 48px)
    fontWeight: 600
    lineHeight: 1.14
    letterSpacing: -0.045em
  title:
    fontFamily: Inter, Arial, sans-serif
    fontSize: 24px
    fontWeight: 600
    lineHeight: 1.14
    letterSpacing: -0.045em
  body:
    fontFamily: Inter, Arial, sans-serif
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.65
  label:
    fontFamily: Inter, ui-sans-serif, system-ui, sans-serif
    fontSize: 14px
    fontWeight: 600
    lineHeight: 20px
  annotation:
    fontFamily: Caveat, cursive
    fontSize: 24px
    fontWeight: 600
    lineHeight: 1.25
  panel:
    fontFamily: Clip Insights Inter, Inter, system-ui, sans-serif
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
rounded:
  sm: 5px
  md: 7.5px
  lg: 10px
  xl: 15px
  install: 100px
  ci-radius-xl: 12px
spacing:
  '1': 4px
  '2': 8px
  '3': 12px
  '4': 16px
  '5': 20px
  '6': 24px
components:
  install:
    backgroundColor: '{colors.primary}'
    textColor: '{colors.background}'
    rounded: '{rounded.install}'
    height: 50px
    padding: 0 22px
  button-primary:
    backgroundColor: '{colors.primary}'
    textColor: '{colors.background}'
    rounded: '{rounded.lg}'
    height: 44px
    padding: 0 16px
  button-outline:
    backgroundColor: '{colors.background}'
    textColor: '{colors.foreground}'
    rounded: '{rounded.lg}'
    height: 44px
    padding: 0 16px
  button-secondary:
    backgroundColor: '{colors.secondary}'
    textColor: '{colors.primary-hover}'
    rounded: '{rounded.lg}'
    height: 44px
    padding: 0 16px
  button-ghost:
    textColor: '{colors.foreground}'
    rounded: '{rounded.lg}'
    height: 44px
    padding: 0 16px
  input:
    backgroundColor: '{colors.background}'
    textColor: '{colors.foreground}'
    rounded: '{rounded.lg}'
    height: 44px
    padding: 4px 12px
  sidebar:
    backgroundColor: '{colors.secondary}'
    textColor: '{colors.primary-hover}'
    rounded: '{rounded.md}'
    height: 36px
    padding: 0 12px
  warning:
    textColor: '{colors.destructive}'
    padding: 2px 8px
  note:
    backgroundColor: '{colors.background}'
    textColor: '{colors.foreground}'
    rounded: '{rounded.xl}'
    padding: 16px 20px
  timestamp:
    textColor: '{colors.ci-accent}'
    padding: '0'
---

# Design System: Clip Insights

<!--
  ONE SOURCE OF TRUTH, FOUR COPIES. Keep this file identical in:
    - clipinsights/DESIGN.md (workspace root, not in git)
    - web-app/DESIGN.md, main-site/DESIGN.md, chrome-extension/DESIGN.md
  Edit the root copy, then copy it to the other three in the same pass. The root
  AGENTS.md has the check command. The root .impeccable/design.json repeats the
  narrative and token names, so update it too.
-->

## Overview

**Creative North Star: "The Study Desk"**

A learner should be able to pick out the lesson, their notes and the next action at a glance. Give each enough room. A sketched star in the margin, a handwritten observation or a stroke of yellow makes the lesson feel personal and keeps the experience playful.

Let the demo and handwritten examples lift off the page. Keep controls simple and their labels direct. Carry the same personality into the dashboard through the material people are studying. Avoid a corporate feel, especially when an actual note or page could illustrate the point.

**Key Characteristics:**

- Ink Blue for actions and emphasis
- Highlighter Yellow behind selected words
- Generous margins around examples and compact tools beside the video

## Colors

The website and app use cool neutrals. The YouTube panel has a warmer paper surface. The preview ramps in the companion JSON are interpolations for inspection. Use the named source tokens in production.

### Primary

- **Ink Blue** marks links, primary actions and focus. Light mode deepens it on hover. Dark mode lightens it. The panel has its own accent and a darker hover (#2d3cc1).

### Secondary

- **Soft Blue** pairs with deeper blue text on selected navigation and secondary actions. **Highlighter Yellow** sits behind the lower half of a phrase. **Starlight** colors the lesson sketches.
- Use success for saved state, warning near a limit and destructive for exhausted allowances, errors or deletion.

### Neutral

- Light pages and cards share white. Use muted text for supporting detail. In dark mode the card is one step lighter than the page and the popover another step lighter (#1b1e28).
- The extension pairs panel ink with warm paper. Its inset canvas is #f6f5f1. Preserve the separate scoped variables in `chrome-extension/src/ui/styles.css`.

### Source tokens

Write the variable or its Tailwind utility (`bg-primary`, `text-muted-foreground`), never the hex value. The website and app define the same names in `main-site/app/theme.css` and `web-app/src/styles/theme.css`, with dark values under `.dark`. The panel defines its own in `chrome-extension/src/ui/styles.css` and has no dark mode.

| Role                       | Website and app                                                                 | Panel                                            |
| -------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------ |
| Primary action, link       | `--primary`, `--primary-hover`, with `--primary-foreground` on top              | `--ci-accent`, `--ci-accent-strong`              |
| Selected or secondary fill | `--secondary`, `--secondary-foreground`                                         | `--ci-accent-soft`                               |
| Page, card, popover        | `--background`, `--card`, `--popover`                                           | `--ci-surface`, inset `--ci-canvas`              |
| Text                       | `--foreground`, supporting `--muted-foreground`                                 | `--ci-ink`, `--ci-text`, supporting `--ci-muted` |
| Quiet fill                 | `--muted`, `--accent`                                                           | `--ci-canvas`                                    |
| Line, field border         | `--border`, `--input`                                                           | `--ci-line`, `--ci-input`                        |
| Focus                      | `--ring`                                                                        | `--ci-focus-ring`                                |
| Error, near limit, saved   | `--destructive`, `--warning`, `--success`                                       | `--ci-danger`, `--ci-warning`, `--ci-success`    |
| Marker, sketches           | `--highlight`, `--starlight` (no Tailwind color name: use `text-(--starlight)`) | None                                             |

**The Color Pair Rule.** When the background changes, take its foreground token with it. In dark mode, a filled primary button needs dark lettering.

## Typography

Inter carries headings, body copy and controls. The site falls back to Arial, the app and panel to system UI. Newsreader italic gives a short phrase emphasis. Caveat gives a captured observation the character of handwriting.

### Hierarchy

- **Display** uses the desktop hero scale from 1024px. At 600px and below use clamp(34px, 10vw, 44px), line height 1.08 and −0.05em tracking. Keep the italic phrase together with its drawn underline.
- **Headline and title** follow the general site scale. Landing section headings use clamp(38px, 3.6vw, 50px), then clamp(30px, 8.2vw, 36px) at 600px and below. Article headings use more leading.
- **Body and label** use generous reading space in guides (16px with 1.95 line height), compact labels in the app and tabular figures for allowances. The panel pairs its 13px body with 11px semibold timestamps.

## Layout

- **Website** uses a centered 1280px container with 48px side allowances, then 32px at 1100px and 20px at 760px. Guides pair a column up to 760px wide with a 240px aside. The aside moves below at 850px.
- **Landing page** stacks copy above the demo below 1024px. A 5 to 7 split becomes 42% and 58% of available column space at 1200px. The wider grid caps at 1180px, with a 40–80px gap and 88px above and 104px below. Place sketches in the margins.
- **App** uses a 4px spacing rhythm. The sidebar occupies 16rem expanded, 3rem collapsed or 18rem in the mobile sheet. Keep the file or document usable when secondary actions move into menus.
- **Extension** holds the panel at 450px (`--ci-panel-height`) with 14px padding, and stays usable from 360px down to 320px wide. Each view scrolls internally so switching tools keeps the video and panel in place.

## Elevation & Depth

Light and playful. Lift the demonstration and handwritten examples while keeping controls simple. The dotted lesson backdrop fades toward the page edge.

### Shadow Vocabulary

- The study panel casts `0 8px 22px rgba(32, 35, 49, 0.12)`. The sample PDF uses `0 26px 68px -18px #2832794a, 0 0 0 1px #121a4110` in light mode.
- Workspace cards use a fine ring and small shadow. The primary app action loses its inset shadow in dark mode and yields to the focus ring during keyboard use.

## Shapes

Web controls and cards derive from a 0.625rem radius (`--radius`, through `rounded-sm` to `rounded-xl`). The extension uses a separate 4, 6, 8 and 12px scale (`--ci-radius-sm`, `-md`, `-lg`, `-xl`): 8px for controls and 12px for the panel. Fine 1px lines separate quiet surfaces. Reserve full rounding for elements such as status chips, avatars and the homepage install link.

## Components

- **Buttons** keep the main action easy to find. The homepage install link lifts 2px on hover and shrinks to 48px high with 17px side padding on phones, then 12px side padding below 390px. General site actions use a 52px minimum, 48px on phones, and a solid focus outline offset 5px. App actions use 44px by default, darken or tint on hover and move down 1px when pressed. The primary app action also rises 2px under a pointer and shrinks to 98% while pressed, unless motion is reduced. Disabled web controls use half opacity. Solid red confirms permanent deletion.
- **Panel buttons** sit four to a row, 44px high, with a 15px icon over an 11px semibold label. Labels stay on one line and keep their descenders visible (`overflow: clip visible`). On hover they take the soft blue fill and accent text.
- **Text links** keep a 24px minimum target. On narrow or touch screens, standalone links on the site and the inline sign-in links in the app grow to 44px.
- **Inputs** sit on the card surface. Use 16px type on phones and 14px from the medium breakpoint. Focus adds a half-opacity blue ring. Invalid fields use a destructive border and tinted ring. Disabled fields take the muted fill.
- **Navigation** marks the current page with a soft fill and medium-weight label. Sidebar rows are 36px on desktop and 44px on mobile, with 18px icons and a 12px gap. Retain the current-page attribute and visible keyboard ring.
- **Chips** pair an 11px status with a lightly tinted background. Change the icon, wording and color together when an allowance runs low or runs out.
- **Captured notes** layer a handwritten sentence over a card with 16px vertical and 20px horizontal padding. The marker spans 48–90% of the line. Keep the words readable before animation starts.
- **Timestamps** act as small seek buttons. On hover the panel blue deepens and the time gains an underline. They keep the browser’s focus outline; the 3px `--ci-focus-ring` belongs to the panel’s text fields.
- **FAQ answers** open over 280ms and close over 220ms while the plus icon turns 45°. Reduced motion, and browsers that cannot animate `details`, show the answer at once.
- **Lesson motion** introduces copy over 400ms and draws the underline over 700ms after a 300ms delay. Reduced motion leaves the complete content in place.

## Do's and Don'ts

### Do:

- **Do** write colors and radii as the source variable or its Tailwind utility, never as a literal value.
- **Do** keep the two web theme files identical and check both light and dark appearances.
- **Do** preserve the 3px keyboard focus treatment on primary buttons.
- **Do** keep the lesson legible with motion reduced.

### Don't:

- **Don't** copy the 100px install radius onto 10px app buttons.
- **Don't** replace the panel’s warm paper and 8px controls with web defaults.
- **Don't** rely on a faint border or chart color alone to convey state. Keep labels visible.
