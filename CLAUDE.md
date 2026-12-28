# Magerie: notes for coding agents

Magerie is painting, procedural nodes, vector and video on one infinite board. The node graph is the document.

- **Stack:** React/TSX, bundled by esbuild, runs on QuickJS and drives C++ elements, laid out by Yoga, drawn with Metal or Direct2D/D3D11. There is no browser and no Electron.
- **Native first:** systems and data live in C++. JavaScript is for the interface. A node's work runs on the GPU; never read a texture back to loop over it in JavaScript.
- **Both systems count:** a kernel has a Metal and an HLSL twin, and a test compares them.

## Commands

| | macOS | Windows |
|---|---|---|
| Build and open | `./run.sh` | `.\run.ps1` |
| One test file | `./test.sh --filter graph-model` | `.\test.ps1 -Filter graph-model` |
| Tests near your change, and every check | `./test.sh --affected` | `.\test.ps1 -Affected` |
| All tests | `./test.sh` | `.\test.ps1` |
| The built app, driven like a person | `./golden-path.sh` | `.\golden-path.ps1` |
| Types only | `cd js && npx tsc --noEmit` | the same |

`npm run build` alone does not change the app you open: the native build bundles the interface itself.

## Rules

- 4 spaces, double quotes, no semicolons in TypeScript. No em dashes anywhere.
- Import another feature only through its entry file (`index.ts`, or the public header).
- New behaviour comes with a test in `js/tests/`, listed in `js/tests/index.tsx`. A test must fail without the change.
- Read [docs/ui-guidelines.md](docs/ui-guidelines.md) before you touch the interface: this is not React Native and not CSS. It begins with the differences.

More: [docs/architecture.md](docs/architecture.md), [docs/adding-a-node.md](docs/adding-a-node.md), [docs/testing-api.md](docs/testing-api.md), [docs/debugging.md](docs/debugging.md).
