# tooltip/

Single, app-wide tooltip surface. Every hover-driven hint in Magerie renders
in **one fixed HUD in the bottom-right corner** of the window. Sources
(toolbar buttons, chat node-pills, …) bind their hover events to the
provider; the HUD shows the content of whatever trigger the pointer has
rested on.

## Why one HUD

- Predictable: users develop muscle memory for where to look.
- No cursor obstruction: the tooltip is never under the pointer.
- One render surface = one styling pass + one accessibility audit.
- Scales to richer content (Alt-revealed details, JSX previews) that a
  floating-near-cursor tooltip can't comfortably host.

## Files

| File | Purpose |
|------|---------|
| `types.ts` | `TooltipContent`, `TooltipBinding`, `TooltipDetails`, `TooltipKey` (keyof the registry), `TooltipHandlers` |
| `registry.ts` | Static entries (`tooltipRegistry`), `getRegisteredTooltip(id)` |
| `TooltipProvider.tsx` | Context (`useTooltipController`), dwell/close-delay state machine, Alt subscription. Exports the timing constants `DWELL_DEFAULT_MS` (600), `CLOSE_DELAY_MS` (120), `TRIGGER_HOLD_MS` (1500, hold for a `trigger()`-flashed tooltip such as keyboard tool activation); tests derive timing from these, never from literals |
| `TooltipHUD.tsx` | Bottom-right renderer (title + shortcut chip + body); `TOOLTIP_FADE_MS` |
| `Tooltip.tsx` | `<Tooltip>` wrapper component (`TooltipProps`: `id` or inline `title/description/details/command/shortcut`, plus `delay`, `disabled`, `style`, `testID`) |
| `useTooltip.ts` | `useTooltip(source, { delay?, disabled? })` returning `TooltipHandlers` `{ onPointerEnter, onPointerMove, onPointerLeave, hide }` |
| `useAltMode.ts` | `useAltMode(subscribe)` subscriber hook for Alt-held state (used by the HUD) |

## Three call-site forms

### Static (most common)

```tsx
<Tooltip id="toolbar.brush">
    <Pressable testID="brush-btn" onPress={selectBrush}>
        <BrushIcon />
    </Pressable>
</Tooltip>
```

The registry entry resolves the title, description, details, and shortcut
(via `command`) at render time, so user shortcut remaps update labels
automatically. A key named inside the text is a `{key:<command>}` token
(`"{key:vectorFrame.end} goes to the end"`): the HUD fills it with the
command's live chord, or "no key" when the user disabled it. When a scope
pushed only at times (a selected node) takes the same chord, a line under the
description names it ("Flipbook, while selected: Add frame",
`tooltip-shadow`). Pinned by `tests/tooltip-live-keys.test.tsx`.

### Hook (when wrapping breaks layout)

```tsx
<Pressable {...useTooltip("toolbar.brush")} onPress={selectBrush}>
    <BrushIcon />
</Pressable>
```

### Dynamic (call site owns content)

```tsx
<Tooltip
    title={pkg.label}
    description={`${pkg.nodes.length} nodes · ${pkg.kind}`}
    details={<NodePackagePreview pkg={pkg} />}
>
    <LinkPill ... />
</Tooltip>
```

Or via the lazy hook form, when the body is expensive to build:

```tsx
<View {...useTooltip(() => ({
    title: pkg.label,
    description: `${pkg.nodes.length} nodes`,
    details: <NodePackagePreview pkg={pkg} />,
}))}>
```

## The registry

`registry.ts` holds every static entry as a single object. Keys follow
`<surface>.<group?>.<action>`: e.g. `toolbar.brush`, `lasso.mode.rect`.

Entry shape (from `types.ts`):

```ts
interface TooltipContent {
    title?: string
    description?: string | ReactNode           // always shown; ReactNode = custom block
    details?: string | string[] | ReactNode    // Alt-revealed
    command?: string                           // resolves shortcut
    shortcut?: string                          // manual override
}
```

`as const satisfies Record<string, TooltipContent>` keeps `TooltipKey` tight
so `<Tooltip id="…">` autocompletes.

## Behavior

- **Open dwell**: the pointer must rest on a trigger before the HUD first
  appears. The delay is resolved per hover as: per-call `delay` override → the
  provider's `dwellMs` (App passes the `tooltipDwellMs` user setting, General →
  "Tooltip Delay"; tooltip/ never imports settings) → a 600ms default.
  The first tooltip pays the full dwell, so a tooltip shows only on a deliberate
  hover, never on a quick sweep across cold UI.
- **Warm-swap**: once the HUD is already up, sliding onto a *different* trigger
  swaps to it instantly: siblings skip the dwell because intent is already
  established. The warm window lasts as long as the HUD is up, including the
  close-grace below; once it fully closes, the next hover pays the dwell again.
- **Close delay**: 120ms grace after pointer-leave before the HUD clears.
  Re-resting on the same trigger within the window cancels the hide (so a brief
  edge-clip doesn't flicker it off); landing on a different trigger swaps to it
  instantly (the warm-swap above, which also cancels the outgoing grace-hide so
  the new tooltip doesn't blink off). `useTooltip().hide()` (gesture dismiss)
  and trigger unmount bypass the grace and snap away immediately.
- **Deliberate-gate tradeoff**: the FIRST tooltip is still gated by the full
  dwell, so scrubbing a toolbar from cold shows nothing until you rest on a
  button. This kills accidental/flickering tooltips during normal work. Only
  after one tooltip has earned its dwell does the warm-swap make the rest
  instant while the HUD stays up. Keep the first-show gate: the warm window
  must open only after a deliberate hover, never on a cold sweep.
- **Alt held**: HUD body expands to show `details` below a divider. There is
  no on-HUD hint text for Alt.
- **Empty content**: no `title`/`description`/`details` → HUD doesn't show.

## Alt detection

Tracked via `magerie.setGlobalModifierObserver`, through keybindings'
`subscribeModifiers` (the slot is shared with the paint tools' Alt eyedropper), a
non-consuming observer slot that fires on every modifier-mask transition, including
modifier-only press/release. macOS routes these via the `flagsChanged:`
NSResponder method (which doesn't surface as keyDown), Windows via the
existing `WM_(SYS)KEYDOWN/UP` for VK_MENU et al.: both paths funnel into
`App::OnModifierChanged`, which deduplicates and fires the observer.

The pointer-event fallback in `useTooltip` (forwarding `e.altKey` on
enter/move) is kept to seed the initial state on first hover: the
native observer only fires on transitions, so it can miss an Alt that's
already held when the app starts.

## Theme tokens

Reads `useOverlay().tooltipBackground / tooltipBorder / tooltipText` (plus
`useColors().glassFill` for the shortcut keycap fill). Do
not hardcode colors here: change the theme to restyle.
