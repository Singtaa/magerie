# build-shims

ESM re-exports of CommonJS packages that hundreds of our files import. esbuild wraps a CommonJS module once per importing file (`__toESM`: a namespace object plus a getter closure per export). Routed through one shim, the bundle wraps it once.

- `react.js`, `jsx-runtime.js`: React and its JSX runtime. Before: 320 + 220 wraps, ~12.6k closures held for the session and walked by every GC (#922).

Wiring: `oneReactWrap` in `../build.js` resolves `react` and `react/jsx-runtime` here for every importer outside `node_modules` and this folder. Pin: `tests/react-one-interop.test.ts`.
