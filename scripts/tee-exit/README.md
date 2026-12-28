# tee-exit

`main.cpp`: a small program around the real `src/core/os/posix/StderrTee.cpp`.
It starts the tee, writes a line, and returns, and the process lives on past
the tee's static destructors. `scripts/check-tee-exit.mjs` (the `teeexit`
gate, Mac only) builds it and runs it; any exit other than 0 is the #1374
abort coming back, where the detached reader locked a destroyed mutex.

Dependencies: `src/core/os/StderrTee.h` and its POSIX source; `clang++` from
the Xcode command line tools.
