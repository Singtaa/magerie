# Settings Module

JS shim over `magerie.settings.*` (native, #181). The settings file
(`~/.magerie/settings.json`) is owned by C++ since P5c-completion;
this layer marshals the typed `AppSettings` schema in and out of the
native opaque-JSON key/value store. React context provides reactive
reads/writes with a 300 ms write debounce.

**Every open window shares the store.** Each window has its own runtime and `SettingsProvider`, so a provider writes only the keys it changed (`saveSettingsKeys`, one `setMany`), never its whole snapshot, which reverted what another window had changed. It subscribes to the store and reads it back on another window's change, keeping its own unwritten keys on top; the event for its own write is ignored. Native keeps one change listener per window (`Settings::AddOnChange`). Reset to defaults still `replace`s the whole store. Pinned by `js/tests/settings-multi-window.test.tsx`.

## Usage

Wrap your app with `SettingsProvider`:

```tsx
import { SettingsProvider } from "../settings"

createApp(
    <SettingsProvider>
        <App />
    </SettingsProvider>
)
```

Read and update settings from any component:

```tsx
import { useSettings } from "../settings"

function MyComponent() {
    const { settings, updateSettings, resetSettings } = useSettings()

    return (
        <Text>{`Font size: ${settings.fontSize}`}</Text>
    )
}
```

## API

| Export | Description |
|--------|-------------|
| `SettingsProvider` | React context provider: loads settings on mount |
| `useSettings()` | Returns `{ settings, updateSettings, resetSettings }` (throws outside provider) |
| `useSettingsOptional()` | Returns context or `null` |
| `loadSettings()` | Read settings from disk (returns defaults if missing) |
| `saveSettings(settings)` | Write settings to disk |
| `getDefaultSettings()` | Returns default `AppSettings` object |
| `boardAids(settings)` / `BoardAids` | The board aids as the board shows them: `rulers` (a Frame's guides with them; Shift+R) and `pixelGrid` (Cmd+'), with their defaults (rulers off, the pixel grid on) in one place (`boardAids.ts`). The board, both shortcuts and the rows in Node Graph > View read it, so they stay in step. Pinned by `js/tests/board-aids-settings.test.tsx` |
| `resolveAutoSaveIntervalMs(settings)` | Autosave interval in ms honoring `autoSaveEnabled` / `autoSaveIntervalSec` |
| `takeSettingsSnapshot(settings)` / `setSettingsOverride(partial \| null)` | Record Mode (`takeSettings.ts`): the settings a take records (every one that can change what its input does; who the person is, their files, the agent server, saving, cache and theme are left out), and a replay window's override. While set, every read through `loadSettings` / `useSettings` sees it, and every write stays in the window's memory: a replay never writes the person's file. Pinned by `js/tests/determinism-settings.test.tsx` |
| `CACHE_PRESETS` / `CachePreset` | `cacheCapacity` preset (low/medium/high) -> pipeline OutputCache `{ maxSize, maxEntries }` |
| `filenameFromPath`, `directoryFromPath`, `formatRelativeDate` | Display helpers (`pathDisplay.ts`) shared by recent-doc consumers |
| `SettingsPage` | The full-screen Settings page (`SettingsPage.tsx`), an app page out of the kit (#926 A9); `app/SettingsOverlay` wires it to app settings |
| `AddonsPanel` / `AddonRow` / `useAddons` | The page's Addons section over an `AddonsController` (`AddonsPanel.tsx`, `AddonRow.tsx`, `useAddons.ts`) |
| `ExtensionFolderRows` | Integrations, under its own Extensions heading (shown once there is a grant): each folder an extension may open and save in (`extensionFolderGrants`; "<name>: opens and saves in", or "<name>: saves in" for a yes from before 26 Nov that saved only), its full path and an outlined Remove (`ExtensionFolderRows.tsx`) |

`SettingsProvider` also supplies the kit's recent colours (`RecentColorsProvider` from `components`), so `ColorPickerPanel` reads and records them without importing settings.
| Types | `AppSettings`, `SettingsContextValue`, `RecentDocument`, `BrushOverride`, `ExtensionFolderGrant` |

## Settings Shape

`AppSettings` covers theme, font sizes, keybindings, recent documents, brush favorites/recents/overrides, recent picker colors, auth token, MCP server enable/port, view transitions (animateTransitions, default on), grid snap, autosave, default canvas size, undo depth, cache capacity, and QuickShape config. See `types.ts` for the full surface: most fields are optional and have defaults in `getDefaultSettings()`.

```typescript
interface AppSettings {
    theme: "carbon"
    fontSize: number              // editor UI base (default: 14)
    codeFontSize: number          // code editors in nodes (default: 14)
    userKeybindings: UserKeybinding[]
    recentDocuments: RecentDocument[]
    agentServerEnabled?: boolean  // local agent server, default: true (registers nothing)
    registerWithClaudeCode?: boolean  // also register it with Claude Code, default: false
    mcpServerPort?: number        // default: 7896
    // ...plus brush, grid snap, autosave, QuickShape, etc.
}
```

## Persistence

- **File:** `~/.magerie/settings.json` (written by native `Settings`)
- **Format:** flat JSON object: top-level keys map to JSON-encoded
  values. Native preserves each value verbatim and sorts keys
  alphabetically on write (diffable / stable).
- **Save strategy:** Debounced (300ms) on `updateSettings`, immediate
  on `resetSettings` and when the caller passes `{ immediate: true }`
  (used for milestone updates like `authToken` clears).
- **Missing file:** Returns defaults silently.
- **Invalid JSON:** Returns defaults silently; individual corrupt
  fields fall back to their per-field defaults via load-time clamping.
- **Schema-of-truth:** Stays TypeScript (`types.ts`). Native treats
  values as opaque text: adding a new field doesn't require a
  C++ rebuild. To remove a field that shipped in a past release,
  add it to the strip-list in `storage.ts`.

## Recent Documents

The MRU list of `.mage` files lives in `AppSettings.recentDocuments` and is the single source of truth for the TitleBar's "Open Recent" submenu and the native File > Open Recent menu. Every window shares it (#278), and nothing copies it: `app/`'s `RecentsTitleBar` and `RecentDocumentsMenuSync` read it from `useSettings()`, and each operation below starts from the store's list, written at once.

| Concern | Where it lives |
|---------|----------------|
| Schema (`{ path, name, lastOpened }`) | `RecentDocument` in `document/types.ts` (the document module owns the record; `types.ts` re-exports it) |
| Persistence | `recentDocuments` field in `settings.json` (auto-saved via `updateSettings`) |
| Add | `addRecentDocument(path)` in `document/useDocumentLifecycle.ts` - dedupes by path, prepends, caps at 10 |
| Remove single | `removeRecentDocument(path)`: pruned on open failure to drop dangling paths |
| Clear all | `clearRecentDocuments()`: wired to the "Clear Recent Documents" submenu action |
| Display helpers | `filenameFromPath`, `directoryFromPath`, `formatRelativeDate` (this module) |

Entry points that add to recents: `saveToPath` (`app/useDocumentSave.ts`, after a successful save) and `applyOpenedDocument` (`app/applyOpenedDocument.ts`, reached by both `handleOpenDocument` and `handleOpenRecent` in `app/useDocumentOpen.ts`). `handleOpenRecent` prunes the entry when the open fails so the next session doesn't keep surfacing a moved or deleted file.

## Dependencies

- `magerie.settings.*` (native, #181): the opaque key/value store +
  file IO. See `js/src/magerie-platform.d.ts` for the binding shape.
- `../keybindings` - `UserKeybinding` type.
- `../components` - the kit: the page's controls and `RecentColorsProvider`.
- `../addons`, `../commands`, `../keycap`, `../utils` - the page's Addons section, shortcut list and helpers.
