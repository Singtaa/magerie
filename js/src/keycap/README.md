# keycap/

`Keycap`: the one key / count pill. A short label (or a small icon) on a filled
box: shortcut keys, the Action Bar's slot keycaps and count badges, tooltip
shortcut chips, the Settings / Omni key rows.

## Why it exists

Key pills were hand-built (`View` + background + radius + padding around a
`Text`) in six places, each spaced by eye, and they kept reading low. The cause
was the Mac text engine: a line with a glyph SF Pro lacks (⌘ ⇧ ⌥, CJK, emoji)
drew its baseline at the fallback font's taller ascent, 2 pt low at fs 13. That
is fixed in `CoreTextEngine::GetHalfLeadingOffset`, and the geometry now lives
here once:

- a FIXED height per size, content centered: the cap-trimmed label is
  cap-centered by layout, so the room above and below the glyphs is equal;
- `minWidth = height`: a one-character key is a square (or a circle, `round`);
- the label is `textAlign: "center"`: layout rounds a text box out to whole
  points, wider than its glyphs, so a left-aligned label sits off centre.

| Size | Height | Font | Used by |
|------|--------|------|---------|
| `xs` | 16 | `fontSizeXs` | Action Bar slot keycap, count badge |
| `sm` | 18 | `fontSizeSm` | Tooltip shortcut chip, `ShortcutHint` badge, `KeyboardHints` |
| `md` | 20 | `fontSizeMd` | (none today) |
| `lg` | 24 | `fontSizeSm` | `ShortcutDisplay` (Settings, Omni commands), Settings "Not set" chip |

Colors, border, weight and family are props; `style` is for placement only.

## Dependencies

`primitives/` (View, Text), `theme/` (tokens), `styles/` (types). It sits BELOW
both `tooltip/` and `components/` so both can use it without a module cycle
(the same reason `primitives/` exists). App code imports it through
`components/`, which re-exports it; `tooltip/` imports `../keycap` directly.

## Tests

`js/tests/keycap-ink.test.tsx` measures glyph ink against the box from real
pixels (`magerie.readPixel`), for a `⌘` key, a digit, CJK and emoji, and for
the real pills in the app. `js/tests/action-bar-look.test.tsx` measures the
Action Bar count badge's ink centre against its circle, across and down, for
one- and two-digit counts.
