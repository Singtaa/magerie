#!/usr/bin/env bash
# Git textconv for .mage documents — makes the opaque SQLite blob diffable.
#
# A .mage is a SQLite database (a manifest-JSON row plus asset/blob tables), so
# a normal `git diff` shows only "Binary files differ" — a multi-MB brush-
# library save hides every param tweak and any stray paint-drift blob. This
# driver prints a stable, human-readable digest so `git diff` shows WHAT
# changed: one line per brush param, plus the asset table and blob totals (a
# swapped texture or an accidental canvas blob shows up as a changed hash or
# byte count). Reads via sqlite3 + jq only — NO engine boot, fast enough for an
# interactive `git diff`.
#
# Wiring: `.gitattributes` (committed) maps `*.mage` to this `mage` diff driver;
# the textconv COMMAND is local git config, set per-clone by
# scripts/setup-git-mage-diff.sh. git invokes this as: mage-params.sh <snapshot>.

set -uo pipefail

f="${1:-}"
[ -n "$f" ] || { echo "usage: mage-params.sh <file.mage>" >&2; exit 2; }

if ! command -v sqlite3 >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
    echo "(binary .mage — install sqlite3 + jq for a readable diff)"
    exit 0
fi

# Soft-bail on anything that isn't a readable .mage (empty/deleted snapshot,
# corrupt blob, or a non-.mage file that happened to match the attribute).
#
# The existence check must come FIRST: `sqlite3 <missing-path>` CREATES the
# file. git always hands us a real snapshot, but a human or an agent running
# this by hand on a guessed path would silently litter a 0-byte "database"
# there and never know. That is exactly how js/src/fixtures/library.mage
# appeared on 2026-07-24 and sat untracked for two weeks looking like a
# mysteriously modified asset library. `-readonly` is the belt to that
# braces: it makes creation impossible even if this check is ever bypassed.
[ -s "$f" ] || { echo "(not a readable .mage document)"; exit 0; }

has_manifest=$(sqlite3 -readonly "$f" \
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='manifest' LIMIT 1" 2>/dev/null)
if [ "$has_manifest" != "1" ]; then
    echo "(not a readable .mage document)"
    exit 0
fi

sqlite3 -readonly "$f" "SELECT json FROM manifest WHERE id=1" | jq -r '
    "# meta: \(.meta.name // "?")   schema \(.schemaVersion // "?")   "
        + "nodes \(.graph.nodes | length)   connections \(.graph.connections | length)",
    "",
    "## brush params (one line per key, sorted)",
    ( .graph.nodes
        | map(select(.type == "brush"))
        | sort_by(.label // .id)
        | .[]
        | (.label // .id) as $b
        | ((.params // {}) | to_entries | sort_by(.key)[]
            | "\($b)  .  \(.key) = \(.value | tojson)")
    )
'

echo ""
echo "## assets (id | type | bytes | hash[:12])"
sqlite3 -readonly -separator '  |  ' "$f" "
    SELECT a.id, a.type, b.byte_size, substr(a.hash, 1, 12)
    FROM assets a JOIN blobs b ON b.hash = a.hash
    ORDER BY a.id;"

echo ""
sqlite3 -readonly "$f" "SELECT '## blobs: ' || count(*) || '   total bytes: ' || COALESCE(sum(byte_size), 0) FROM blobs;"
