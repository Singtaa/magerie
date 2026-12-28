#!/usr/bin/env bash
# One-time, per-clone setup: register the readable git diff driver for .mage
# documents. `.gitattributes` (committed) maps `*.mage` to the `mage` diff
# driver; this sets the textconv COMMAND that driver runs — local git config
# can't be committed, so each fresh clone runs this once. Idempotent.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
git config diff.mage.textconv scripts/mage-params.sh
echo "Registered: diff.mage.textconv -> scripts/mage-params.sh"
echo "\`git diff\` on any committed .mage now shows a readable param/asset digest."
