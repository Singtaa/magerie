# Recipes

Copy-pasteable compositions for full UI surfaces. Unlike `examples/components/` (single-component showcases), each recipe is a complete, real-world arrangement of shells you can fork as the starting point for a feature.

## How to use

1. Pick the recipe closest to what you're building.
2. `./run.sh <recipe-name>` to see it live.
3. Copy the file into your feature area and modify.
4. Read the paired test in `js/tests/recipe-*.test.tsx` to see which invariants the surface must hold.

## Recipes

| File | Surface | Demonstrates |
|------|---------|--------------|
| `settings-panel.tsx` | Settings | `SettingsModal`, `SettingsSection`, `SettingsToggle`, `SettingsSegmented`, `SettingsSlider`, `SettingsTextField`, `SettingsRow` (custom control) |
| `node-anatomy.tsx` | Nodes | `NodeSection`, `NodeParamRow` (label+control, toggle-style, label-less), `NodeControlLabel` (standalone with fixed width), `NodeSliderRow`, `NodeColorEditor` |
| `node-list.tsx` | Node lists | `NodeListRow`, `NodeListRowToggle`, `NodeListRowLabel` in three compositions (layers-style, picker-style, marker-style) |
| `toolbar-gallery.tsx` | Toolbars | `Toolbar` (row + column), `ToolbarButton` (sm/md/lg with fill and rail active styles), `ToolbarSeparator` |
| `ui-audit-gallery.tsx` | All (audit sheet) | The UI Belief Audit: every standard component/pattern rendered with a caption stating the exact tokens Claude believes are correct (RULE = from docs, GUESS = instinct). Review surface for correcting the model's UI beliefs; corrected metrics get pinned in `ui-audit-gallery-content.tsx` + the paired test. |

Paired tests: `js/tests/recipe-settings.test.tsx`, `recipe-node-anatomy.test.tsx`, `recipe-node-list.test.tsx`, `recipe-toolbar-gallery.test.tsx`, `ui-audit-ink.test.tsx`. A Chat recipe is still pending (surface contract in `docs/ui-chat.md`).

## Why recipes exist

Showcases answer "how does this control work?". Recipes answer "how do I put together a working Settings page?". AI agents writing a new Settings page should fork the recipe rather than assemble shells from scratch by reading docs.
