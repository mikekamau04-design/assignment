# Mobile 5: shop colours in the seller app

| | |
|---|---|
| **Goal** | Sellers choose how their shop page looks to customers (spec: vendor theming, Phase 5 backend). The API supported it; the seller app did not. |
| **Apps** | Seller app (new *Shop colours* screen); customer app (the shop page now uses all six colours, not just the header). Shared code in `africart_core`. |
| **API changes** | None. |
| **Business rules** | Unchanged. AfriCart's rules still apply: readability checked before saving, presets-only or fixed background if the Super Admin says so, and a theme can be turned off by an admin. |
| **Tests** | Seller 10 (4 new), customer 8 (1 new), shared package 14 (3 new), rider 13. All pass. |

## The seller's screen

*Shop profile → Shop colours*:

1. **How customers see your shop:** a small copy of the customer's shop page that updates as colours change: header, a product with its name, description and price, a badge, and an "Add to cart" button.
2. **Readability, checked by the API as the seller edits** (it waits until they stop for 0.4 s):
   - "Easy to read" in green, or "Hard to read" with each problem in plain words, e.g. *Text on page background: 1.6:1 (needs 4.5:1)*.
   - The API's suggestions become one-tap fixes: *Use a readable text: #6A6A6A*. The suggestion keeps the seller's hue and only darkens or lightens it.
   - Tips (for example a weak accent) are shown but do not block saving.
3. **Start from a preset** (AfriCart Green, Charcoal, and any the Super Admin adds).
4. **Your colours:** main colour, soft colour, accent, buttons, text, page background. Each opens a palette of 32 colours, plus an exact `#RRGGBB` field for a brand colour.
5. **Save colours**, enabled only when something changed and the check passes. The API checks again on save, so the app cannot bypass it.
6. **Use AfriCart's colours instead** (reset), when the shop has its own.

When AfriCart has a say:
- **Presets only:** the single-colour rows are replaced by "AfriCart currently allows the presets only".
- **Background fixed:** that row is disabled ("Fixed by AfriCart").
- **Turned off by an admin:** a red card gives the reason ("Colours imitate another brand"), and editing and saving are hidden. Customers see the AfriCart colours.

The app sends only what the seller changed: the preset, plus the colours that differ from it. That matters because the API refuses individual colours when only presets are allowed.

## One theme function for both apps

`shopThemeData(base, shopTheme)` in `africart_core` builds the shop page's look:
- **Header:** the main colour.
- **Page:** the background colour.
- **Text:** the text colour.
- **Badges and ratings:** the accent.
- **Chips and highlights:** the soft colour.
- **Buttons:** the button colour, with black or white text, whichever reads better.

Cards and fields are derived from the shop's colours so nothing clashes. The seller's preview and the customer's shop page both use it, so the preview is what customers get.

- **Readable text colour:** chosen by the same WCAG contrast rule as the API (`bestTextOn`). The customer app used to use a rougher brightness cut-off that could disagree with what the API had approved.
- **No colours chosen:** a shop without its own colours keeps the AfriCart look unchanged.

## Bug found and fixed

| Bug | Effect | Fix |
|---|---|---|
| The rating and distance line in the customer's shop header was a row of fixed-width texts | With a long distance or a large phone text size it ran off the right edge (found when the new test opened a shop page, which no earlier test did) | One line that shortens with "…" (also the category name) |

## Checked

- **Seller app tests:**
  - A preset is sent as the preset alone, then saved.
  - Grey text on white is "Hard to read", with the problem and ratio shown and saving blocked; the suggested colour fixes it and the saved request contains it.
  - An admin-disabled theme shows the reason and cannot be edited.
  - Presets-only hides single colours.
- **Customer app test:** a purple shop's page uses its header, background and colours; a shop without colours keeps AfriCart green.
- **Shared tests:**
  - Colour parsing and printing.
  - WCAG contrast: black on white is 21:1; the API's example of #CCCCCC on white is 1.61:1.
  - Black or white text picked like the API.
  - The theme sets the page, text and button colours.

**In Edge against the live API (2026-10-07):**
- The seller chose a purple main colour and grey text.
- The screen showed "Hard to read" (1.6:1, needs 4.5:1), and the suggested readable grey fixed it.
- The colours saved, and a customer opening the shop saw the purple header and the saved text colour.

Fixed during the check: the readability tips showed the API's field names ("accentColor on backgroundColor"); they now read "Accent on page background".
