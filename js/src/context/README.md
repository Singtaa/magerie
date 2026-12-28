# Context Providers

Shared React contexts for cross-component communication. These provide app-level state that multiple unrelated components need to access.

## Files

| File | Purpose |
|------|---------|
| `types.ts` | The context values, the InternalDrag payload, state, drop zone and source shapes |
| `DocumentContext.tsx` | Document handle access for reading/writing assets in the archive |
| `InternalDragContext.tsx` | In-app drag substrate: a typed payload (`color` / `brush` / `omni`) dragged from a source control onto a registered drop zone (Action Bar, Board). Live position + payload live in refs for the hot path; drop zones may be bounded (hit-tested) or bounds-less (fallback) |
| `useInternalDragSource.ts` | Press-vs-drag gesture helper for an InternalDrag *source*: threshold-splits click from drag, feeds startDrag/updateDrag/notifyDrop. A crossed drag commits on release anywhere (routes to a bounded zone or the bounds-less fallback); a sub-threshold release is a click; only lost pointer capture cancels. Use on a plain `View` (a `Pressable`'s press re-render blips pointer capture) |
| (no `textInputFocus.ts`) | `onTextInputFocusChange` / `setTextInputFocused` live in `../keybindings`; `index.ts` re-exports them for backward compatibility |

## Usage

```tsx
import { DocumentProvider, useDocumentOptional } from "../context"

// Wrap app with providers
<DocumentProvider handle={docHandle}>
    <App />
</DocumentProvider>

// In components
const doc = useDocumentOptional()   // null outside a provider
```

## Hooks

| Hook | Description |
|------|-------------|
| `useDocumentOptional()` | Access document context (returns null if no provider) |
| `useInternalDrag()` | Access in-app drag context (throws if no provider) |
| `useInternalDragOptional()` | Access in-app drag context (returns null if no provider) |
| `useInternalDragSource(opts)` | Drag-source gesture wiring (onPointerDown/Move/Up/LostPointerCapture) for an element; null-safe outside a provider |

## Functions

| Function | Description |
|----------|-------------|
| `onTextInputFocusChange(cb)` | Register callback for text input focus changes (used by KeybindingsProvider) |
| `setTextInputFocused(focused)` | Notify that a text input gained/lost focus (used by TextInput) |

## Dependencies

- `../document` -- DocumentHandle type and asset ID generation
- `../fs` -- `hasNativeFS` check before embedding assets
- `../assets` -- `AssetRef` type in the brush drag payload
- `../keybindings` -- Re-exports textInputFocus functions
