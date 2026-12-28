# js/src/updater/

JS bindings + UI for `magerie.updater` (declared in `magerie-platform.d.ts`).
Backed by `IUpdater` (`src/core/updater/Updater.h`) on the native side:

- macOS: `AppleUpdater` (Sparkle 2)
- Windows: `WindowsUpdater` (Velopack, via the vendored `vpkc` C library
  at `vendor/vpkc/`, statically linked)
- Test harness / dev builds without a platform updater installed:
  `NullUpdater` (no-op, permanently `idle`)
- Steam builds (`-DMAGERIE_STEAM_BUILD=ON`, #555): also `NullUpdater`.
  Steam owns updates, so Sparkle/Velopack are forced out at CMake level
  and `magerie.buildFlavor` reads `"steam"` (update UI hides itself, e.g.
  About's Check for Updates button: `app/App.tsx` asks
  `distribution.offersUpdates()` and hands `AboutDialog` no
  `onCheckForUpdates` there)

JS observes the same shape across all of these.

## Files

| File | Purpose |
|------|---------|
| `types.ts` | The `UpdaterState` union |
| `useUpdaterState.ts` | `useUpdaterState()` hook |
| `UpdateReadyNotifier.tsx` | `<UpdateReadyNotifier />` + `UPDATE_READY_NOTIFICATION_ID` (`"updater.ready"`, for dismiss/lookup) |

## API

```ts
import { useUpdaterState, UpdateReadyNotifier, type UpdaterState } from "./updater"
```

- **`useUpdaterState(): UpdaterState`** (`"idle" | "downloading" | "ready"`) - React hook
  that subscribes to state transitions. Returns `"idle"` and skips the
  subscription when `magerie.updater` is absent (test harness, build
  without a platform updater), so components don't need defensive checks.

- **`<UpdateReadyNotifier />`**: headless publisher. Renders nothing;
  while state is `"ready"` it raises an "Update ready" card in the
  top-right notification area (`js/src/notifications`), and retracts it
  if the updater leaves that state. The card's Restart action calls
  `magerie.updater.installPendingUpdate()`, entering the platform
  updater's install-and-relaunch flow (Sparkle on Mac, Velopack's
  `Update.exe` on Windows). Unsaved work is asked about first, in every open
  window; Cancel keeps the app and the card, and a second press asks again. Mount once at the App root,
  inside a `NotificationProvider`.

## When the notification shows

Platform-specific defaults:

- **Mac:** Sparkle's `SUAutomaticallyUpdate: YES` (written into the Info.plist
  by `CMakeLists.txt`, since 0.1.5) downloads + installs silently on quit. Most users never
  need the notification because their next quit applies the update
  automatically.
- **Windows:** Velopack downloads to disk in the background. The card's
  Restart installs it (`WindowsUpdater::InstallPendingUpdate()`); so does the
  next start with no other Magerie window open. Nothing installs on a plain
  quit.

The notification exists for the case where:

- A long-running session has a downloaded update waiting + the user wants
  to apply it without quitting manually (Mac), or wants to apply it at
  all (Windows).
- Cross-device: someone open + close + open the app and want to verify
  they're on the latest.

## Lifecycle

The native subscription holds a `JSValue` ref to the callback through a
`SubscriberHandle` (see `UpdaterBindingState` in
`src/core/scripting/bindings/UpdaterBindings.h`). `unsubscribe()` (returned
from `onStateChanged`) frees it. Component unmount in `useEffect` cleanup
calls this automatically; nothing leaks across App teardown either
(`UpdaterBindingState`'s destructor unhooks any remaining subscribers).
