# Building Magerie

## What you need

| | macOS | Windows |
|---|---|---|
| System | macOS 15.0 or newer (the oldest we've used is 15.7), Apple Silicon | Windows 11, x64 |
| Compiler | Full Xcode 16 or newer for the Metal compiler | Visual Studio 2022 17.5 or newer with "Desktop development with C++" for [C11 atomics](https://devblogs.microsoft.com/cppblog/c11-atomics-in-visual-studio-2022-version-17-5-preview-2/) |
| Also | [Git](https://git-scm.com), [Node.js](https://nodejs.org) 22 or newer, [CMake](https://cmake.org) 3.20 or newer, [Rust](https://rustup.rs) | the same, and [PowerShell 7](https://aka.ms/powershell) |

With Xcode 26 the Metal compiler is a separate download: `xcodebuild -downloadComponent MetalToolchain`. If `xcode-select -p` names the command line tools, point it at Xcode: `sudo xcode-select -s /Applications/Xcode.app`.

Rust builds the spreadsheet engine. Install it with rustup, not Homebrew: rustup fetches the pinned version on the first build.

The first build downloads npm packages, Rust crates, libwebp and, on Windows, a few pinned libraries for `vendor/`. Keep apostrophes (`'`) out of the repository, build and Cargo home paths. If your home folder has one, set `CARGO_HOME` to a path without it before installing Rust.

Get the code with git, not as a ZIP: the affected tests need its history, and Windows can block scripts from a downloaded ZIP.

```bash
git clone https://github.com/Singtaa/magerie.git
cd magerie
```

On Windows:

- Use the app named PowerShell 7 (`pwsh`), not Windows PowerShell. Open a new window after installing the tools, so it finds them.
- Install Visual Studio before Rust, which needs its compiler and linker.
- Install CMake from cmake.org even if Visual Studio brought its own: that one isn't on the PATH. In the installer, choose to add CMake to the PATH.
- If PowerShell says that running scripts is disabled, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.
- If a build failed before Visual Studio was installed, delete the `build` folder and run again.

Run the commands below from the repository root.

## Build and run

```bash
./run.sh          # macOS
```

```powershell
.\run.ps1         # Windows, in PowerShell 7
```

The script installs the npm packages, fetches pinned libraries on Windows, compiles and opens the app. The first build can take ten minutes or more. On Windows it prints nothing after `Building C++ app` until it's done; `build\build-cpp.log` shows it working. Later builds compile only what changed. As a guide to disk space, one Windows build and test run used about 1.6 GB in the project folder and 900 MB outside it for Rust and npm.

Two things look like faults and aren't: a line that says `vendor/sherpa-onnx` is missing or not found only means this build has no Voice Notes, and npm's `deprecated` warnings are harmless.

| Also | macOS | Windows |
|---|---|---|
| Reload the interface as you save | `./run.sh --dev` | `.\run.ps1 -Dev` |
| Open one example, from `js/src/examples/` | `./run.sh counter` | `.\run.ps1 counter` |

The run scripts make a development build. It never updates itself. It keeps settings, recent documents and the user library in `~/.magerie-dev` on Mac or `%USERPROFILE%\.magerie-dev` on Windows. It shares the connection token and discovery directory (`~/.magerie/run`) with the finished app so local assistants can find it.

Both builds also share downloaded models in `~/Library/Application Support/com.magerie.Magerie/addons` on Mac or `%USERPROFILE%\AppData\Local\DragonGround\Magerie\addons` on Windows.

By default, sign-in, feedback, sharing and publishing use our servers. With `--dev` (`-Dev`) they look for local servers that aren't in this repository. Add `--prod` (`-Prod`) to use our servers while reloading the interface. Addons always download from `dl.magerie.com`.

## Test

| | macOS | Windows |
|---|---|---|
| One file, by name | `./test.sh --filter graph-model` | `.\test.ps1 -Filter graph-model` |
| Affected tests and static checks | `./test.sh --affected` | `.\test.ps1 -Affected` |
| Everything | `./test.sh` | `.\test.ps1` |
| The golden path | `./golden-path.sh` | `.\golden-path.ps1` |

The golden path starts the built app in a folder of its own and uses it like a person: it opens boards, paints, saves and quits. The tests never start the whole app, so run it after a change to startup, windows or files. It needs Node.js 22.13 or newer.

Work on a branch off `origin/main`. The runner compares your work with the common ancestor of those branches. To use a different base, pass `--affected-base <ref>` or `-AffectedBase <ref>`. For example, if your local `main` holds the original code, run `./test.sh --affected --affected-base main` or `.\test.ps1 -Affected -AffectedBase main`.

Run the full suite if the runner asks for it (exit 3), or if you changed `src/` and it selected no tests. In the latter case only static checks ran.

On macOS, use Apple's Terminal app and allow System Audio Recording when prompted. The tests listen to Magerie's audio. From another shell, use `scripts/normal-prio.sh ./test.sh`: it opens a Terminal window for the run once the keyboard and mouse have been idle for two minutes. A full run measures timing, so leave the computer idle while it runs.

On Windows a big run can use about 6 GB of memory, and on a slower PC it can hit the 600 second limit for each group of tests. Set `$env:MAGERIE_TEST_TIMEOUT = 1200` first.

For automatic test timeouts on macOS, install GNU coreutils (`brew install coreutils` if you use Homebrew). The runner looks for `gtimeout` or `timeout`.

Some tests skip until you build their local boards. For example, run `./make-fixture.sh subgraph-min` or `.\make-fixture.ps1 subgraph-min` to generate `fixtures/subgraph-min.mage`. See the [fixture guide](js/src/fixtures/README.md) for other boards.

[Writing a test](js/tests/README.md)

## Optional parts

- **Automatic updates** are only for the app we sell, and are off here.
- **Speech** (Voice Notes) builds when Xcode or Command Line Tools has the macOS 26 SDK and runs on macOS 26 or newer. On Windows run `.\scripts\fetch-onnxruntime.ps1` first, then `.\scripts\build-sherpa-onnx.ps1` once before building. The rest of the app builds without speech.
- **On-device models** download from the Addons panel. On Windows the build scripts fetch ONNX Runtime and DirectML for inference.
- **[vendor/README.md](vendor/README.md)** lists the libraries a build can take in, their versions and where they come from.

## Your own version

If you publish a changed version, give it its own name and icon:

- Set `MAGERIE_APP_NAME` and the macOS `MAGERIE_BUNDLE_ID` in `CMakeLists.txt`. These control the macOS bundle metadata and the Windows product name and description. The executable target and build scripts still use `Magerie`, with outputs `Magerie.app` and `Magerie.exe`.
- Check the icon name and document type identifiers in `src/platform/apple/macos/Info.plist.in`, the company and file names in `src/platform/windows/Magerie.rc.in`, `MAGERIE_COPYRIGHT` in `CMakeLists.txt` and the names in the interface.
- Replace `src/platform/apple/macos/Magerie.icns` and `assets/windows/Magerie.ico`.

## When it doesn't work

[docs/troubleshooting.md](docs/troubleshooting.md) has the common ones. Otherwise open an issue with the last lines the script printed. Look through them first: a log can hold file paths, names and addresses.
