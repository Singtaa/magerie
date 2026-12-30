# Magerie

Paint, generate, draw and edit video on one infinite board. For macOS and Windows.

Every canvas, generator, filter, vector frame and video track is a node. Connect them, paint on any of them, and what comes out can be painted on again.

[magerie.com](https://magerie.com) has films, the Handbook and the finished app.

## Two ways to get it

- **Build it yourself, free.** The whole app is here, under the GPL.
- **The finished app.** Signed for Mac and Windows, with updates, a Discord role and priority for your reports. It isn't on sale yet. It will be $35 once, and that is what pays for this work.

## Build it

You need [Git](https://git-scm.com), [Node.js](https://nodejs.org) 22 or newer, [CMake](https://cmake.org) 3.20 or newer and [Rust](https://rustup.rs) for the spreadsheet. The first build needs the internet for the pinned Rust version and a few libraries. Allow a few gigabytes of disk space.

**macOS** 15 or newer on Apple Silicon, with the full Xcode 16 or newer for the Metal compiler

```bash
./run.sh
```

**Windows** 11 x64, with Visual Studio 2022 17.5 or newer and its C++ workload, in [PowerShell 7](https://aka.ms/powershell)

```powershell
.\run.ps1
```

Both build the app and open it. A build of your own never updates itself. More: [BUILD.md](BUILD.md).

## Find your way

| Where | What |
|---|---|
| `src/` | The app in C++: elements, painting, pipeline, video, meshes, and one folder per system in `src/platform/` |
| `js/src/` | The interface and the nodes in TypeScript and React, running on QuickJS |
| `shaders/` | The base Metal pipeline in `shaders/metal/Primitives.metal`. Most shaders live in `src/platform/apple/shared/`, `src/platform/windows/` and `js/src/nodes/` |
| `js/tests/` | The tests: `./test.sh`, or `.\test.ps1` on Windows |
| `docs/` | Guides. Start with [adding a node](docs/adding-a-node.md) and [the architecture](docs/architecture.md) |

Comments and a few guides name a page, a release script or an issue number that is not here. Those are notes from before the code was public.

## Taking part

Bug reports, ideas and code are all welcome. [CONTRIBUTING.md](CONTRIBUTING.md) says what helps: one thing per pull request, with a test.

A security problem: please use "Report a vulnerability" under the Security tab, not an issue.

## License

Copyright © 2024-2026 DragonGround LLC

GPL-3.0 with three added permissions, for a Windows component, for extensions and for what you make: [LICENSE](LICENSE) and [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md). What Magerie is built on: [third-party/](third-party/README.md).

- **We claim nothing in what you make.** The license covers the program, not the boards, pictures and films you make with it.
- **Your extensions can have any license** when they use Magerie only through its commands, its script API and its extension interface. Code copied out of Magerie stays under the GPL. The added permissions say exactly what counts.
- **The name and the logo** are not part of the license. If you publish a changed version, give it its own name and icon: [BUILD.md](BUILD.md#your-own-version) says where they are.
