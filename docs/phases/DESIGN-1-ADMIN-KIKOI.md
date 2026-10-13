# Design 1: "Kikoi", the admin dashboard's own look

| | |
|---|---|
| **Goal** | Give the admin and Super Admin site a distinctive identity instead of a generic template. |
| **Changed** | `admin/admin_dashboard`: new `src/theme.css` (design layer), `components/BrandMark.tsx` (logo), sign-in page, sidebar, favicon. Page logic is unchanged. |
| **Tests** | Dashboard 25/25 pass; production build OK. Checked in Edge: sign-in, dashboard, Security Center, orders, Super Admin pages; light, dark and phone width. |

## The idea

Named after the kikoi, the woven Kenyan cloth.

- **Woven stripe:** forest, gold, terracotta, sand and sky. It runs along the top of the sidebar and the sign-in panel, under every page title, and across the sign-in card.
- **Deep forest sidebar** with a faint woven texture. The active page has a gold marker and a gold icon tile.
- **Warm sand surfaces**, instead of grey and white.
- **Savanna gold** as the accent: the focus ring, selection colour and the dot under the active tab.
- **Space Grotesk** for titles and figures, **Inter** for text. Both are bundled with the dashboard (no outside font service).
- **Logo mark:** a gold sun rising over the savanna behind the "A". It is used in the sidebar, on the sign-in screen and as the favicon.
- **Sign-in:** a split screen. On one side the forest panel with the stripe, the sun, the line "Kenya's marketplace, run with care." and four facts; on the other the form. Phones show only the form.

## Admin vs Super Admin

The Super Admin part is visibly different, so nobody is in the high-privilege area by accident:
- In the menu, the *Super Admin* heading is gold, with a crown and a gold-led woven rule.
- On every Super Admin page, a "♛ Super Admin area" marker appears in the top bar, and the title stripe uses the gold-led weave.

## Rules for future screens

- Use the tokens (`--brand`, `--gold`, `--surface`, `--surface-2`, `--border`, `--muted`, `--kikoi`, `--font-display`), never fixed colours. Light and dark are both designed (`prefers-color-scheme`).
- New pages get the stripe automatically through `PageHeader`.
- Numbers in tiles use `.stat__value`, which uses the display font with tabular figures.
- Charts keep one series per chart in `--series-1`, a teal with at least 4.5:1 contrast on the surface in both modes.
