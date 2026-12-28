#!/bin/sh
# Builds the layout-1 .mage files the #1160 migration test opens
# (js/tests/blobstore-migrate-v1.test.tsx). The schema SQL is main's
# InitSchema as of 97a9afaaf, the last layout-1 build; the rows are what its
# WriteAsset, AliasAsset and StageFile leave. Re-run only to change them:
#   sh js/tests/fixtures/blobstore-v1/make-fixtures.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

schema="BEGIN;
PRAGMA auto_vacuum = INCREMENTAL;
PRAGMA user_version = 1;
CREATE TABLE IF NOT EXISTS manifest (  id   INTEGER PRIMARY KEY CHECK (id = 1),  json TEXT    NOT NULL);
CREATE TABLE IF NOT EXISTS blobs (  hash      TEXT    PRIMARY KEY,  byte_size INTEGER NOT NULL,  mime      TEXT,  data      BLOB    NOT NULL,  refcount  INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS assets (  id            TEXT PRIMARY KEY,  type          TEXT NOT NULL,  hash          TEXT NOT NULL REFERENCES blobs(hash),  original_path TEXT);
CREATE INDEX IF NOT EXISTS idx_assets_type ON assets(type);
CREATE INDEX IF NOT EXISTS idx_assets_hash ON assets(hash);
COMMIT;"

sha() { shasum -a 256 "$1" | cut -d' ' -f1; }

# 1.5 MB: two 1 MB chunk rows after the migration, the last one short.
# Byte i is (i * 7 + i / 4096) mod 251, the same formula the test checks.
node -e '
const n = 1.5 * 1024 * 1024, a = Buffer.alloc(n)
for (let i = 0; i < n; i++) a[i] = (i * 7 + Math.floor(i / 4096)) % 251
require("fs").writeFileSync(process.argv[1], a)' "$tmp/big.bin"
: > "$tmp/empty.bin"
mp4="$repo/js/tests/fixtures/video/tiny-audio.mp4"

board="$here/board.mage"
rm -f "$board"
sqlite3 "$board" "PRAGMA journal_mode = DELETE; $schema"
sqlite3 "$board" "
PRAGMA foreign_keys = ON;
BEGIN;
INSERT INTO manifest (id, json) VALUES (1, '{\"name\":\"layout 1 board\"}');
INSERT INTO blobs (hash, byte_size, data, refcount) VALUES ('$(sha "$mp4")', $(stat -f%z "$mp4"), readfile('$mp4'), 2);
INSERT INTO assets VALUES ('importedImage-clip.mp4', 'importedImage', '$(sha "$mp4")', '/Users/someone/clip.mp4');
INSERT INTO assets VALUES ('importedImage-clip-again.mp4', 'importedImage', '$(sha "$mp4")', NULL);
INSERT INTO blobs (hash, byte_size, data, refcount) VALUES ('$(sha "$tmp/big.bin")', $(stat -f%z "$tmp/big.bin"), readfile('$tmp/big.bin'), 1);
INSERT INTO assets VALUES ('render-big.mp4', 'importedImage', '$(sha "$tmp/big.bin")', NULL);
INSERT INTO blobs (hash, byte_size, data, refcount) VALUES ('$(sha "$tmp/empty.bin")', 0, X'', 1);
INSERT INTO assets VALUES ('note-empty.txt', 'text', '$(sha "$tmp/empty.bin")', NULL);
COMMIT;"

# A session staging file whose stage was cut off: a named small asset, and a
# 384 KB row no asset names, zero-filled with its first 128 KB written (main's
# StageFile: the zero-filled row with refcount 1, then a chunk a transaction).
staging="$here/mid-stage.mage"
rm -f "$staging"
{ head -c 131072 "$tmp/big.bin"; head -c 262144 /dev/zero; } > "$tmp/half.bin"
sqlite3 "$staging" "PRAGMA journal_mode = DELETE; $schema"
sqlite3 "$staging" "
PRAGMA foreign_keys = ON;
BEGIN;
INSERT INTO manifest (id, json) VALUES (1, '{}');
INSERT INTO blobs (hash, byte_size, data, refcount) VALUES ('$(sha "$mp4")', $(stat -f%z "$mp4"), readfile('$mp4'), 1);
INSERT INTO assets VALUES ('importedImage-small.mp4', 'importedImage', '$(sha "$mp4")', NULL);
INSERT INTO blobs (hash, byte_size, data, refcount) VALUES ('$(printf 'a%.0s' $(seq 64))', 393216, readfile('$tmp/half.bin'), 1);
COMMIT;"

# A layout this build does not know: refused, never opened.
future="$here/future-v3.mage"
rm -f "$future"
sqlite3 "$future" "PRAGMA journal_mode = DELETE; $schema PRAGMA user_version = 3;"

sqlite3 "$board" "VACUUM"
sqlite3 "$staging" "VACUUM"
ls -l "$here"/*.mage
