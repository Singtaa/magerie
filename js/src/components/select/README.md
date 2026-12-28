# Select

Dropdown selection family.

| Export | Purpose |
|--------|---------|
| `Select` | Self-contained dropdown: trigger button + anchored menu in screen space. For settings, panels, dialogs, popovers. |
| `SelectMenu` | The presentational option list (card chrome + accent highlight + scroll cap). Shared by `Select` and the node graph's `DropdownOverlay`. |
| `SELECT_OPTION_HEIGHT` (26) | Canonical row height. The list caps at 300 high and opens at least 80 wide (`SelectMenu.tsx`). |
| `selectMenuHeight(count, rowHeight)`, `selectMenuFitWidth(options, fontSize)` | The list's outer height, and the width that shows its longest label whole: for a caller that places the list before it renders (`DropdownOverlay`). |

## Which one to use

- **Screen-space UI** (settings, panels, dialogs): `<Select value options onChange />`. The menu renders `position: "fixed"` so it escapes `overflow: hidden` ancestors. It shows under the trigger at once; once measured, it moves over the trigger when under would cross the window's bottom, and stays inside across (`placeUnder` in `../menuPlacement.ts`).
- **Inside node bodies**: use `SelectControl` from `node-graph/controls/` - nodes live in the world container, so the menu must portal to graph level (`DropdownOverlay`) to track pan/zoom. That list is at least as wide as its longest label (the trigger's width zooms, the text doesn't), moves up or left to stay inside the board, and closes on Escape. Both render options through `SelectMenu`, so the look stays identical.

## Usage

```tsx
import { Select } from "../components"

<Select
    value={format}
    options={[
        { label: "PNG", value: "png" },
        { label: "JPEG", value: "jpeg" },
        // An option may carry an icon name: the row shows it before the label.
        { label: "WebP", value: "webp", icon: "ui-image" },
    ]}
    onChange={setFormat}
    testID="export-format"
/>
```

`testID` stamps `-toggle`, `-menu`, `-menu-option-<value>`, and `-backdrop` sub-IDs.

## Dependencies

- `../../primitives` (View, Text), `../Pressable`, `../Icon`, `../ScrollView`, `../AppOverlay` (`useAppOverlay` for the fixed-position menu)
- `../../theme` - colors, sizing, typography, shadows, effects
