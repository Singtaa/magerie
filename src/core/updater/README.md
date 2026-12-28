# src/core/updater/

Process-level auto-updater interface. The `IUpdater` abstract class is the
single binding surface JS sees as `magerie.updater`; per-platform code
installs a concrete implementation at app init.

## Shape

- `Updater.h`: interface + `UpdaterState` enum + `GetUpdater()`, the one
  way to reach the updater (installed with the other platform services,
  `runtime/PlatformServices.h`, #926 A13; fails loudly before that).
- `Updater.cpp`: `GetUpdater()` and `MakeNullUpdater()` (no-op,
  permanently Idle): the entry point's explicit choice in test mode, the
  Steam flavor and builds without Sparkle or Velopack.
- `FeedToken.{h,cpp}`: `GetUpdateFeedToken()`: the signed-in session
  token both updaters embed as a PATH prefix in their feed URLs
  (`https://dl.magerie.com/t/<token>/paid/mac/appcast.xml`, Velopack
  base likewise). Path, not query, because Velopack joins RELEASES
  filenames onto the base URL. Empty when signed out (tokenless URLs).
  `GetUpdateFeedUrl(tail)` is the whole URL, and the one place that picks
  the feed: `paid/`, or `edge/` while Settings' `bleedingEdgeBuilds` is on.

## Flavors and the feed

- **Steam (`MAGERIE_STEAM_BUILD`, #555):** Sparkle and Velopack are not
  linked even when vendored; the binding stays on `NullUpdater`, so
  `magerie.updater.*` is inert and `magerie.buildFlavor` reads `"steam"`.
  Steam owns updates. JS must gate every update affordance on the flavor
  (an ungated one is a dead button, not a crash).
- **Bleeding edge builds:** the same app under `edge/`, numbered A.B.C.N
  after regular release A.B.C (`release-mac.sh A.B.C --edge N`), so the next
  regular release is newer than any of them. Neither updater goes back, so
  turning them off keeps the build until then.
- **Feed prefix (#615):** both updaters poll `paid/` on `dl.magerie.com`
  (`AppleUpdater.mm`, `WindowsUpdater.cpp`, and `SUFeedURL` in
  `CMakeLists.txt`); the dl worker serves it only to an entitled session.

Only our release lanes build with `-DMAGERIE_UPDATES=ON` (off by default, and
forced off in a dev or Steam build): a build someone else makes never asks the
feed, so it can't replace itself with ours. The lanes check the artifact.

## Platform implementations

- macOS: `src/platform/apple/shared/AppleUpdater.{h,mm}` wraps Sparkle 2's
  `SPUStandardUpdaterController` + observes delegate callbacks to drive
  the `Idle → Downloading → Ready` state machine.
- Windows: `src/platform/windows/WindowsUpdater.{h,cpp}` wraps
  `Velopack::UpdateManager` from vpkc (vendored at `vendor/vpkc/`,
  linked statically; see `vendor/README.md`). The C++ side runs on a
  dedicated worker thread because the vpkc API is synchronous. CMake
  defines `MAGERIE_VELOPACK=1` only when the vendor dir is present;
  otherwise the binding falls back to NullUpdater.
  See `docs/windows-notes.md` "Velopack and AAS release gotchas" for
  details. Shipping as of v0.1.15 (closes #216 + #222).

## Lifecycle

`main.mm` (macOS) constructs `AppleUpdater` and installs it with the other
platform services, before the AppDelegate. The instance owns the
`SPUStandardUpdaterController`. Sparkle asks the feed-URL delegate during
that construction, before the install, so `GetUpdateFeedToken` is the one
`HasPlatform()` caller and answers tokenless there.
A manual check is About's Check for Updates button
(`magerie.updater.checkForUpdates()`); there is no menu item.

`WinMain.cpp` (Windows) does the same with `WindowsUpdater`, which checks
nothing in test mode. Before App shutdown it calls
`GetUpdater().Shutdown()`, so the worker thread joins while QuickJS and the
main loop are intact. A worker inside a check or a download is not waited for
(Velopack cannot be interrupted, and the process would outlive its window
until it was done): it ends with the process, and the next launch downloads
again. Installing an update closes the window as its X does, save question
included, after every other window of the install has closed the same way (each
is a process, and Velopack's Update.exe kills what still runs). Cancel keeps
the app and the update. `InstallOnExit()`, WinMain's last call, starts
Update.exe, so the normal teardown is done by then (#1512).
Velopack also installs a downloaded update at the next start; WinMain turns
that off when another Magerie of the install runs. The updater object itself,
like every platform service, is never destroyed: it lives until the process
ends.

## Threading

- `GetUpdater()` is safe to call from any thread once the platform services
  are installed.
- Subscriber callbacks fire on whichever thread the platform updater
  emits state changes (Sparkle's background queue on Mac, a dedicated
  worker thread on Windows). The JS bindings layer marshals to the main
  thread via `MainThreadQueue::Post` before invoking JS callbacks.
- `NullUpdater` callbacks never fire, so threading isn't a concern there.

## JS surface

See `magerie.updater` in `js/src/magerie-platform.d.ts`. Hook + UI live in
`js/src/updater/`.
