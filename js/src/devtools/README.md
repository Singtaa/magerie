# Devtools: In-App React Inspector

In-app component tree inspector for debugging Magerie applications. Walks the React fiber tree and displays component hierarchy, props, hooks state, and highlights native elements.

## Usage

Add `<Inspector />` to your React tree:

```tsx
import { Inspector } from "../devtools"

createApp(
    <>
        <MyApp />
        <Inspector />
    </>,
    { nativeTitlebar: true }
)
```

Press **F12** to toggle the inspector panel.

## Features

- **Component tree**: Collapsible view of all React components with color-coded types
- **Search**: Filter components by name, testID, or text content
- **Props inspector**: View props and decoded hooks state (useState, useRef, useMemo, etc.)
- **Element highlight**: Hover a component to see its native element bounds overlaid on screen
- **Live style editing**: View and modify computed styles on native elements (View, Text, Path, Image)
- **Manual refresh**: Tree snapshots once on open; use the Refresh button after UI changes (no polling timer, so an open panel costs nothing per frame)
- **Self-filtering**: Inspector components are excluded from the tree view

## Architecture

| File | Purpose |
|------|---------|
| `types.ts` | Shape file: fiber node types, tree node types, hook info |
| `fiberWalker.ts` | Walks fiber tree, decodes hooks, produces flat display tree |
| `Inspector.tsx` | Main panel component with F12 toggle |
| `ComponentTree.tsx` | Collapsible tree view with syntax coloring |
| `PropsPanel.tsx` | Props and hooks state display for selected component |
| `StyleEditor.tsx` | Live computed style viewer and inline editor |
| `styleProperties.ts` | Property schemas, read/write helpers, enum maps |
| `ValueDisplay.tsx` | JS value renderer with syntax highlighting |
| `HighlightOverlay.tsx` | Blue overlay on hovered element bounds |

## Color coding

| Color | Component type |
|-------|---------------|
| Cyan (`#61dafb`) | Host/native elements (View, Text, Image, etc.) |
| Yellow (`#e5c07b`) | Function/class components |
| Purple (`#c678dd`) | Context providers, Suspense |
| Gray (`#abb2bf`) | Fragments, text nodes |

## Style Editor

The **Styles** tab in the right panel shows computed style values for the selected native element. Values are read from native getters (`getBackgroundColor()`, `getStyle()`, etc.) and can be edited inline.

**Editing behavior:**
- Click a number/color/string value to enter edit mode (inline TextInput)
- Press Enter to apply, Escape to cancel
- Click an enum value (flexDirection, alignItems, etc.) to cycle through options
- Changes are applied directly to the native element, bypassing React
- Changes are live but will be overwritten on the next React re-render

**Supported element types:** View (~35 properties), Text (~21), Path (~6), Image (~9), Icon (~1)

**Property categories:** Dimensions, Spacing, Flexbox, Flex Item, Position, Appearance, Effects, Typography, Stroke, Fill, Visual, Layout

## Dependencies

- Reads the fiber root via `getFiberRoot()` from the reconciler module
- Uses `useShortcut()` from the keybindings module for F12 toggle
- Uses theme colors via `useColors()` for consistent styling
