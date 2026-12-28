# Popover

The anchored floating-card shell: one canonical look (menu-recipe background, backdrop blur 16, `radiusLg`, md shadow, 1px menu border) and one behavior set (focus capture/restore via `useOverlayFocus`, Escape closes, pointer events stopped at the card).

## Positioning modes

- **Parent-positioned** (default): parent renders `<Popover>` inside its own absolutely-positioned slot (the titlebar does this for the rename popovers). No backdrop by default - the parent owns outside-click dismissal.
- **Self-positioned**: pass `position={{ x, y }}` (screen coords). Renders `position: "fixed"` plus a full-screen transparent click-catcher that closes on press. Never opens off the window: hidden until its first layout, then moved the least to sit inside (`keepInWindow` in `../menuPlacement.ts`, via `../useWindowFit.ts`), so an anchor that measures differently on another OS cannot push it past an edge.

## Usage

```tsx
import { Popover, TextInput } from "../components"

<Popover testID="rename-popover" onClose={close} initialFocusTestID="rename-input" minWidth={220}>
    <TextInput testID="rename-input" ... />
</Popover>
```

- `initialFocusTestID`: focus a child (e.g. text input) on mount instead of the card. Prior focus restores on unmount either way.
- `backdrop`: override the click-catcher default (true when `position` is set, false when parent-positioned).
- Content padding defaults to `paddingVertical: 8`; rows manage their own horizontal padding. Props: `types.ts`.

## Dependencies

- `../useOverlayFocus` - focus lifecycle
- `../../theme` - menu recipe, shadows, sizing, spacing
