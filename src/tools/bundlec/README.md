# bundlec: JS bundle → QuickJS bytecode compiler

`magerie-bundlec <input.js> <output.bin>` compiles the esbuild bundle to
QuickJS bytecode (single source file: `main.cpp`). Shipped releases carry `Resources/bundle.bin` instead of
plain-text `bundle.js` (reverse-engineering hardening: no readable/editable
source in the payload, plus faster startup since the parse step is skipped
at launch).

## Why a dedicated tool (not `qjsc`)

It links the **same** `quickjs` static lib target the app links, so the
bytecode format always matches the engine that loads it. QuickJS bytecode
has no cross-version stability contract; building writer and reader from
one source tree removes the skew risk entirely.

## Flags that matter

- `JS_WRITE_OBJ_STRIP_SOURCE`: quickjs-ng embeds full source text in
  bytecode by default (for `Function.prototype.toString`). Stripping it is
  the point. Consequence: `toString()` on app functions no longer returns
  source in shipped builds.
- Debug info (pc2line) is **kept** so stack traces still report
  `bundle.js:<line>` against the minified bundle.

## Where it runs

- **CMake bundle copy** (both platforms, `BundleCopy_JsBundle_*`): generates
  `Resources/bundle.bin` next to the copied `bundle.js` whenever
  `js/dist/bundle.js`, bundlec or the app changes, so local Release builds
  always carry a loadable bytecode bundle.
- **Release scripts** (`scripts/release-mac.sh`,
  `scripts/release-windows.ps1`): regenerate `bundle.bin` fresh from
  `js/dist/bundle.js`, then delete `bundle.js` from the payload. The
  loader (`ScriptLoader`) prefers `bundle.js` when present, so pruning it
  is what switches a shipped app to the bytecode path: dev flows are
  unaffected by design.

## Testing the bytecode path

Compile the test bundle and point the app at it; the whole suite then runs
from bytecode (`ScriptLoader` treats a `--test=` path ending in `.bin` as
bytecode):

```powershell
cd js; npm run build:test; cd ..
.\build\Release\magerie-bundlec.exe js\dist\test-bundle.js js\dist\test-bundle.bin
.\build\Release\Magerie.exe --test=js\dist\test-bundle.bin
```
