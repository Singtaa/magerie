#!/bin/bash
# Build C++ binary only (no tests)

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="$SCRIPT_DIR/build"

mkdir -p "$BUILD_DIR"
cd "$BUILD_DIR"

if [ ! -f "CMakeCache.txt" ]; then
    echo "▸ Configuring CMake..."
    cmake ..
fi

echo "▸ Building C++ app..."
# pipefail so the cmake exit code propagates through the `tail` pipe —
# otherwise the pipeline reports tail's status (always 0) and a compile
# failure prints "Build complete" (#287 item 1).
set -o pipefail
# Bounded parallel compile at nice 10 (scripts/build-jobs.sh).
if nice -n 10 cmake --build . --parallel "$("$SCRIPT_DIR/scripts/build-jobs.sh")" 2>&1 | tail -5; then
    echo "✓ Build complete"
else
    echo "✗ Build failed"
    exit 1
fi
set +o pipefail
