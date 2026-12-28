#!/usr/bin/env bash
# Regenerates docs/script-api.md from the script API spec table + node
# registry schemas. Invoked via `npm run docs:scriptapi` (from js/).
#
# The banner installs a permissive Proxy as `globalThis.magerie` BEFORE any
# module initializer runs: the app module graph reads native bindings at
# module scope (e.g. getFontMetrics), which don't exist under node.
# The proxy absorbs those reads; the docs path itself never touches it.
set -euo pipefail
cd "$(dirname "$0")/.."

BANNER='const __magic = new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : __magic), apply: () => __magic, construct: () => __magic }); globalThis.magerie = __magic;'

npx esbuild scripts/gen-script-api-docs.ts \
    --bundle --platform=node --format=cjs \
    --outfile=../_scratch-gendocs.cjs --log-level=error \
    --define:__DEV__=false \
    --banner:js="$BANNER"
node ../_scratch-gendocs.cjs
rm -f ../_scratch-gendocs.cjs
