# tools/: build-time helper executables

Small standalone binaries built alongside the app. Not shipped to users;
they run during builds and release cuts.

- [`bundlec/`](bundlec/README.md): compiles the esbuild JS bundle to
  QuickJS bytecode (`bundle.bin`) for release payloads.
