# Building Magerie

## What you need

| | macOS | Windows |
|---|---|---|
| System | macOS 15 or newer, Apple Silicon | Windows 11, x64 |
| Compiler | Xcode 16 or newer, the full app: the command line tools alone have no Metal compiler | Visual Studio 2022 with "Desktop development with C++" |
| Also | [Git](https://git-scm.com), [Node.js](https://nodejs.org) 22 or newer, [CMake](https://cmake.org) 3.20 or newer, [Rust](https://rustup.rs) | the same, and [PowerShell 7](https://aka.ms/powershell) |

With Xcode 26 the Metal compiler is a separate download: `xcodebuild -downloadComponent MetalToolchain`. If `xcode-select -p` names the command line tools, point it at Xcode: `sudo xcode-select -s /Applications/Xcode.app`.

Rust builds the spreadsheet engine. rustup fetches the pinned version on the first build.

The first build needs the internet: npm packages, Rust's packages, libwebp and, on Windows, a few pinned libraries for `vendor/`. Put the folder somewhere without an apostrophe (`'`) in its path: the spreadsheet engine does not build there.

## Build and run

```bash
./run.sh          # macOS
```

```powershell
.\run.ps1         # Windows, in PowerShell 7
```

One command does it all: it installs the npm packages, on Windows fetches a few pinned libraries into `vendor/`, compiles, and opens the app. The first time takes about three minutes on a Mac and ten on Windows, later only what changed. The folder grows to about 2.4 GB.

| Also | macOS | Windows |
|---|---|---|
| Reload the interface as you save | `./run.sh --dev` | `.\run.ps1 -Dev` |
| Open one example, from `js/src/examples/` | `./run.sh counter` | `.\run.ps1 counter` |

A build of your own is a development build: it keeps its files in `~/.magerie-dev`, apart from the finished app, and it never updates itself. The two share `~/.magerie/run`, where an open Magerie tells AI assistants on your computer how to reach it.

What it still shares with the finished app: downloaded models (addons), and in `~/.magerie` the file that lets AI assistants on your computer connect.

It uses our servers when you sign in, send feedback or download an addon. With `--dev` (`-Dev`), signing in and feedback look for a server on your own computer instead, which is not part of this repository, so those two don't work there; add `--prod` (`-Prod`) for ours. Addons always come from our server. A sign-in is only ever sent to the server that gave it.

## Test

| | macOS | Windows |
|---|---|---|
| One file, by name | `./test.sh --filter graph-model` | `.\test.ps1 -Filter graph-model` |
| What your change can reach, and the style checks | `./test.sh --affected` | `.\test.ps1 -Affected` |
| Everything | `./test.sh` | `.\test.ps1` |

On the Mac, run everything from the Terminal app. macOS asks once whether Terminal may record system audio: the tests listen to the sound Magerie plays, and nothing else. A full run opens windows and measures time, so leave the computer alone while it runs.

How to write one: [js/tests/README.md](js/tests/README.md).

## Optional parts

- **Automatic updates** are only for the app we sell, and are off here.
- **Speech** (Voice Notes): on the Mac it is built when Xcode has the macOS 26 SDK, and runs on macOS 26. On Windows run `scripts/build-sherpa-onnx.ps1` once. Without it the rest builds and runs.
- **On-device models** download inside the app, from its Addons panel. The build needs nothing for them.
- **[vendor/README.md](vendor/README.md)** lists the libraries a build can take in, their versions and where they come from.

## Your own version

If you publish a changed version, give it its own name and icon:

- the name and the bundle id: `MAGERIE_APP_NAME` and `MAGERIE_BUNDLE_ID` in `CMakeLists.txt`
- the icons: `src/platform/apple/macos/Magerie.icns` and `assets/windows/Magerie.ico`

## When it doesn't work

[docs/troubleshooting.md](docs/troubleshooting.md) has the common ones. Otherwise open an issue with the last lines the script printed. Look through them first: a log can hold file paths, names and addresses.
