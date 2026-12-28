# Settings Surface

Shells for the Settings UI. Every Settings page or pane in Magerie composes from this folder.

## Why a surface shell

Settings always renders as a full-screen overlay. The base typography scale is too small for that context; row heights have to be larger; the modal frame, sidebar nav, and content scroll behavior is identical every time. These shells bake those decisions in so consumers never have to pick a row height or font size, and so the look stays consistent across sections.

## The shells

| Shell | What it owns | When to use |
|-------|--------------|-------------|
| `SettingsModal` | Backdrop, frame, header (with Done), sidebar nav, scrolling content area | Once per Settings UI |
| `SettingsSection` | Title, optional description, optional Reset, divider, vertical row gap | One per logical group inside an active section |
| `SettingsRow` | Label + optional description + custom control slot; with a `testID`, its texts are `<testID>-label` and `<testID>-description` | Custom controls that aren't covered by the typed rows |
| `SettingsToggle` | Label + iOS-style pill switch, whole-row clickable | Boolean values |
| `SettingsSegmented` | Label + segmented control with sliding active indicator | 2-5 discrete options with short labels |
| `SettingsSlider` | Label + Slider with full-screen defaults baked in | Bounded numeric values |
| `SettingsTextField` | Label + TextInput with full-screen defaults baked in | Short bounded text (ports, paths, identifiers) |

See `js/src/examples/recipes/settings-panel.tsx` for a complete copy-pasteable composition. See `docs/ui-settings.md` for the surface contract and common mistakes.

## Don'ts

- Don't import `Slider`, `TextInput`, `Pressable`, or `View` directly to build a settings row. Use the shells.
- Don't pass arbitrary `fontSize`, `height`, or `padding` overrides into a shell to make it match some other surface. If the shell looks wrong for your case, the shell is wrong and we fix it once.
- Don't hardcode the row height, label width, or pill dimensions in a consumer. Those live in the shells.
