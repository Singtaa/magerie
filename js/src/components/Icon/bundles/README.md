# Icon Bundles

Pre-defined icon sets registered with the native `IconRegistry` at app startup. `js/src/index.tsx` calls `registerAppIcons()` and `registerUiIcons()` once before the first render.

## Files

| File | Exports | Contents |
|------|---------|----------|
| `app-icons.ts` | `registerAppIcons` | Activity-bar icons: `files`, `settings`, `keyboard`, `panels`, `star` (registered as `app-*`) |
| `ui-icons.ts` | `registerUiIcons` | ~60 toolbar/control icons (registered as `ui-*`): playback transport, flip/rotate/lock, chevrons, eyedropper/paint/palette, layers/copy/trash/import/share, eye toggles, grip, pen/vector-pen/shape tools, lasso/eraser/smudge/clone/heal, transform, robot, zap, ... |
| `index.ts` | Re-exports both bundles; surfaced through `components/index.ts` and `magerie-react.ts` |

The table inside each `register*Icons()` call is the source of truth for names; read it in `ui-icons.ts` rather than a copied list here.

## Usage

```tsx
import { Icon } from "../components"

<Icon name="ui-brush" size={14} color="#b8b8c8" />
<Icon name="app-settings" size={16} />
```

## Adding Icons

1. Add the SVG string to the relevant bundle file (use `currentColor` for fill/stroke so the `color` prop works).
2. Register it inside the bundle's `register*Icons()` call.
3. For a new bundle: new file, export a register function, add to `index.ts`, `components/index.ts` and `magerie-react.ts`.

Supported SVG subset and the not-supported list: see [`../README.md`](../README.md).
