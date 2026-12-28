# tools/: small executables built beside the app

- [`bundlec/`](bundlec/README.md) (`magerie-bundlec`): compiles the esbuild JS
  bundle to QuickJS bytecode (`bundle.bin`). Build time only, not shipped.
- [`route/`](route/README.md) (`magerie-route`): which running Magerie a
  `magerie` shell command reaches. Shipped beside the app's executable.
