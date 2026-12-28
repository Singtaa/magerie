#!/bin/bash
# Prints how many compile jobs a dev `cmake --build . --parallel N` should
# use (test.sh, golden-path.sh, run.sh, build.sh, bench.sh, make-fixture.sh,
# release-mac.sh, release-steam.sh; scripts/check-build-jobs.mjs keeps it so).
#
# Without --parallel, the Unix Makefiles generator compiles one file at a
# time: a batch of C++ changes on a 14-core Mac built serially. The count is
# bounded so a build beside a test lane does not take every core:
#   MAGERIE_BUILD_JOBS   if set to a positive integer, that;
#   macOS                the performance cores (hw.perflevel0.physicalcpu),
#                        else the physical cores;
#   elsewhere            half the online CPUs;
#   fallback             4.
# Always prints one positive integer, so a caller never passes an empty value.
# The callers run the build at nice 10 on the Mac, so it yields to a suite.

is_count() { case "$1" in ''|*[!0-9]*) return 1 ;; *) [ "$1" -gt 0 ] ;; esac; }

if is_count "${MAGERIE_BUILD_JOBS:-}"; then
    echo "$MAGERIE_BUILD_JOBS"
    exit 0
fi
n=""
if [ "$(uname)" = "Darwin" ]; then
    n="$(sysctl -n hw.perflevel0.physicalcpu 2>/dev/null)"
    is_count "$n" || n="$(sysctl -n hw.physicalcpu 2>/dev/null)"
else
    n="$(getconf _NPROCESSORS_ONLN 2>/dev/null)"
    is_count "$n" && n=$(( (n + 1) / 2 ))
fi
is_count "$n" || n=4
echo "$n"
