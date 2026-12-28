# Vendor Dependencies

Third-party frameworks downloaded locally (not committed to git). All but one
are optional: without it, its feature is off and the rest of the app still
builds. The one a Windows build needs is the WebView2 SDK. On Windows
`run.ps1`, `test.ps1` and `golden-path.ps1` fetch what is missing; a Mac
build needs nothing from here.

Each one's licence text, at the version pinned below, lives in
`third-party/licenses/` and ships in the app's third-party notices. When you
bump a version here, copy the new version's licence text there too and update
`third-party/manifest.json`: `scripts/check-third-party.mjs` fails until you do.

## Sparkle.framework (Mac auto-updater)

Sparkle 2 provides automatic updates for macOS apps with EdDSA signatures
and a native update UI.

### One-time install

Only a release build uses it:

```bash
curl -L -o /tmp/Sparkle.tar.xz \
    https://github.com/sparkle-project/Sparkle/releases/download/2.9.2/Sparkle-2.9.2.tar.xz
mkdir -p vendor
tar -xf /tmp/Sparkle.tar.xz -C vendor/
```

The release refuses a vendored Sparkle that is not this version. Bump both
when refreshing Sparkle: check [the releases page](https://github.com/sparkle-project/Sparkle/releases)
for the latest 2.x stable.

After extraction you should have:

- `vendor/Sparkle.framework/Versions/B/Sparkle`
- `vendor/bin/generate_keys`
- `vendor/bin/sign_update`
- `vendor/bin/generate_appcast`

CMake auto-detects the framework: no further config needed for the build.
If absent, the build continues without Sparkle (`MAGERIE_SPARKLE` macro is
undefined and the in-app updater UI is omitted). Steam builds
(`MAGERIE_STEAM_BUILD`) leave Sparkle out even when it is vendored.

## Generate signing keys (once, then back up)

```bash
./vendor/bin/generate_keys
```

This:

1. Creates an EdDSA key pair.
2. Stores the **private key** in your macOS Keychain
   (item: "https://sparkle-project.org Ed25519").
3. Prints the **public key** to stdout: paste it into the `SUPublicEDKey`
   entry of `MAGERIE_SPARKLE_PLIST_KEYS` in `CMakeLists.txt` (substituted
   into `src/platform/apple/macos/Info.plist.in`).

> **Critical:** back the private key up off-machine before relying on it.
> Lose it and you can't ship signed updates against the public key your
> users already have. Easiest backup:
>
> ```bash
> ./vendor/bin/generate_keys -x ~/Magerie-sparkle-private-key.txt
> # Then move that file to 1Password / a vault. Delete the local copy.
> ```

## Generating the appcast

`scripts/release-mac.sh` calls `vendor/bin/generate_appcast` automatically
against the local R2-mirror directory; you should not need to invoke it
by hand.

The appcast format itself: see `vendor/SampleAppcast.xml` (extracted with
the framework), or the live one at `SUFeedURL`
(`https://dl.magerie.com/paid/mac/appcast.xml`, set in `CMakeLists.txt`).

## vpkc (Windows auto-updater C library)

Velopack provides a Rust-implemented C library (`vpkc`) that the C++ app
links against to drive the check / download / apply flow. Same role as
Sparkle on Mac. Without this vendor `MAGERIE_VELOPACK` is undefined,
`WindowsUpdater.cpp` isn't compiled, and the binding layer falls back
to `NullUpdater` (no auto-update on Windows). Steam builds leave it out even
when vendored.

### One-time install

```powershell
$version = "1.2.0"
Invoke-WebRequest `
    -Uri "https://github.com/velopack/velopack/releases/download/$version/velopack_libc_$version.zip" `
    -OutFile vendor\velopack_libc.zip
Expand-Archive -Path vendor\velopack_libc.zip -DestinationPath vendor\vpkc -Force
Remove-Item vendor\velopack_libc.zip
Set-Content vendor\vpkc\VERSION.txt "velopack_libc $version"   # the release checks it against vpk
```

Bash equivalent on a Mac/Linux dev box (Velopack ships static libs for
those platforms too, but Mac uses Sparkle so the macOS static lib is
only useful if you ever revisit the Mac side on Velopack):

```bash
curl -L -o /tmp/velopack_libc.zip \
    "https://github.com/velopack/velopack/releases/download/1.2.0/velopack_libc_1.2.0.zip"
mkdir -p vendor
unzip /tmp/velopack_libc.zip -d vendor/vpkc/
echo "velopack_libc 1.2.0" > vendor/vpkc/VERSION.txt
```

**Keep the version aligned with `vpk`.** Both live on the same GitHub
release tag. If you upgrade `vpk` (`dotnet tool update --global vpk`),
refresh `vendor/vpkc/` with the matching archive: protocol changes
across Velopack versions are not committed-to and a mismatch can
silently break the check / download / apply flow.

`scripts/fetch-vpkc.ps1` checks a present `vendor/vpkc/` as well as a fresh
one: its `VERSION.txt` must be the pin and its DLL's SHA-256 the pinned
`-DllSha256`, or it refuses and says how to refresh (`scripts/vendor-pin.ps1`;
the other fetch scripts check their `VERSION.txt` the same way). Prefer it
over the hand install above, which a stamp alone cannot vouch for.

After extraction you should have:

- `vendor/vpkc/include/Velopack.h`: C API
- `vendor/vpkc/include/Velopack.hpp`: C++ wrapper (what we use)
- `vendor/vpkc/lib/velopack_libc_win_x64_msvc.dll{,.lib}`: Windows x64 MSVC DLL and its import lib (what we link, #1088; the DLL is copied beside the exe as `velopack_libc.dll`, the name the import lib records)
- `vendor/vpkc/lib-static/velopack_libc_win_x64_msvc.lib`: static lib (not used: a second Rust static lib beside the spreadsheet engine's collides at link)
- Equivalents for arm64 + x86 Windows, macOS, Linux

CMake auto-detects the DLL and copies it next to `Magerie.exe`: no further config needed for the build.

## onnxruntime-dml (Windows on-device inference)

ONNX Runtime with the DirectML execution provider + the DirectML
redistributable, backing `src/platform/windows/WindowsOnnxRuntime.cpp`
(#355). Populate with `scripts/fetch-onnxruntime.ps1` (PowerShell).

The script downloads the pinned NuGet packages
(`Microsoft.ML.OnnxRuntime.DirectML` + `Microsoft.AI.DirectML`: versions
pinned in the script; run the on-device model tests before bumping) and lays out:

- `vendor/onnxruntime-dml/include/`: ORT C/C++ headers + `dml_provider_factory.h`
- `vendor/onnxruntime-dml/lib/onnxruntime.lib`: import lib
- `vendor/onnxruntime-dml/bin/onnxruntime.dll`, `bin/DirectML.dll`: copied
  next to `Magerie.exe` post-build (and packed into the Velopack release)

CMake auto-detects the lib. Absent → inference reports unavailable, the
addon AI nodes stay gated, everything else builds and runs normally.

## sherpa-onnx (Windows speech engine for Voice Notes)

Built, not fetched: `scripts/build-sherpa-onnx.ps1` compiles sherpa-onnx and
the libraries it links as static libraries, from archives pinned by SHA-256,
against `vendor/onnxruntime-dml` (run `fetch-onnxruntime.ps1` first). It
lays out:

- `vendor/sherpa-onnx/include/sherpa-onnx/c-api/c-api.h`
- `vendor/sherpa-onnx/lib/*.lib`
- `vendor/sherpa-onnx/sources/`: the archives. Keep Eigen's: it is MPL-2.0,
  so we must be able to hand its source over. No source is patched.

CMake auto-detects `lib/sherpa-onnx-c-api.lib`. Absent: Windows has no speech
engine and everything else builds. `ensure-vendor-deps.ps1` says so in a line
and never compiles it; a release build refuses to go without it at its pin.

## webview2 (Windows Webpage node, #1089)

The WebView2 SDK behind `src/platform/windows/WindowsWebpageRenderer.cpp`.
Populate with `scripts/fetch-webview2.ps1`: it downloads the pinned
`Microsoft.Web.WebView2` NuGet package (version and SHA-256 in the script)
and lays out:

- `vendor/webview2/include/`: `WebView2.h`, `WebView2EnvironmentOptions.h`
- `vendor/webview2/lib/WebView2LoaderStatic.lib`: the loader, linked into
  `Magerie.exe`, so no `WebView2Loader.dll` ships

Required: without it CMake stops at configure, so a Windows build can never
ship a Webpage node that renders nothing. `scripts/ensure-vendor-deps.ps1`
fetches it before `test.ps1`, `run.ps1` and `golden-path.ps1` build. The SDK is not the runtime: the
WebView2 Runtime ships with Windows 11, and on a machine without it the node
says it needs the runtime.

## ConPTY redistributable (Windows terminal, #561)

The Terminal node drives a pseudoconsole. Windows ships one in `kernel32`,
but its behaviour and fix level track the OS build, so a Win10 1809 machine
and a current Win11 machine run visibly different conhosts. Bundling the
redistributable pair pins one known-good implementation everywhere - the same
practice WezTerm and node-pty follow.

**This is load-bearing, not just consistency polish (#591).** Measured on
Win11 22631: the OS pseudoconsole FILTERS most DEC private modes out of the
VT stream it hands back. Dumping every `ESC[?...h/l` that reaches our reader:

| | modes forwarded |
|---|---|
| bundled conpty.dll | `?1000h` `?1006h` (mouse), `?1004h/l` (focus), `?9001h/l` (win32-input), `?25h/l` |
| OS kernel32 ConPTY | `?25h/l` only |

So with the OS pseudoconsole a TUI's request for mouse reporting never reaches
vterm, the terminal never enters a mouse mode, and clicks are never forwarded -
htop is not clickable and vim gets no wheel. No app-side change can recover it;
the sequence is gone before we see it. **A Windows checkout without
`vendor/conpty/` will fail the mouse-reporting e2e** in
`js/tests/terminal-p1.test.tsx`, which is exactly how this was found.

### One-time install

```powershell
pwsh -NoProfile -File scripts/fetch-conpty.ps1
```

Pass `-Version` to pin a different release of the
`Microsoft.Windows.Console.ConPTY` NuGet package, or `-Rid` for a different
architecture (default `win-x64`). After it runs you should have:

- `vendor/conpty/conpty.dll`
- `vendor/conpty/OpenConsole.exe`
- `vendor/conpty/VERSION.txt`

Both files matter: `conpty.dll` locates `OpenConsole.exe` by looking beside
itself, so the build copies the PAIR next to `Magerie.exe`. Shipping one
without the other is worse than shipping neither.

### When absent

Optional like every other dependency here. CMake prints

```
vendor/conpty/ not found: bundled ConPTY disabled, using the OS pseudoconsole. Run scripts/fetch-conpty.ps1.
```

and `ConPty.cpp` resolves `CreatePseudoConsole` / `ResizePseudoConsole` /
`ClosePseudoConsole` from `kernel32` instead. The terminal works either way,
but consistency across Windows builds is lost and so is DEC mouse / focus
mode forwarding (see #591 above).
