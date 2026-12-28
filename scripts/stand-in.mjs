// stand-in.mjs: a process of a check's own at a path of its choosing, which the OS does not weigh
// at launch (#1291). A check that proves "the process at this path is ours" needs a real
// executable there, since both identity proofs read the executable's path (`ps -o comm=`).
//
// What it is, by measurement (18 Nov, one launch each, syspolicyd from 71 MB):
//   - node linked or copied to a new path: 2.7-3.5 GB. It is third-party code under a Developer ID.
//   - a tiny C program built here, ad hoc signed by the linker: flat. This is the macOS stand-in.
//   - a copy of /bin/sleep: killed at launch (a platform binary outside its place).
//   - a #!/bin/sh script: flat, but the process is /bin/sh, so a path proof cannot see it.
// The rule: a check's process at a fresh path is code built here, never a copy or link of a
// third-party signed binary or of a platform one. Windows: a copy of System32's PING.EXE, which
// Windows runs from anywhere, as check-guard-run.ps1 does.
import fs from "node:fs"
import path from "node:path"
import { execFileSync } from "node:child_process"

// Sleeps its first argument in seconds (600 if none), so a stand-in its check lost ends by itself.
// A second argument, in MB, it allocates and fills with random bytes first, so the memory is its
// own footprint (top's MEM), not a reservation, and the compressor cannot shrink it: the memory
// watchdog's live proof (check-mem-watch.mjs, #1293). A memset of memory never read is a dead
// store that clang -O2 removes with its malloc (18 Nov: the stand-in held 1 MB).
const IDLE_C = [
    "#include <stdlib.h>",
    "#include <unistd.h>",
    "int main(int argc, char **argv) {",
    "    unsigned left = argc > 1 ? (unsigned)atoi(argv[1]) : 600;",
    "    size_t mb = argc > 2 ? (size_t)atoi(argv[2]) : 0;",
    "    if (mb) { char *p = malloc(mb << 20); if (!p) return 1; arc4random_buf(p, mb << 20); }",
    "    while (left) left = sleep(left);",
    "    return 0;",
    "}",
    "",
].join("\n")

/** Puts a stand-in executable at `to` and returns how to launch it: { exe, args }. It idles for
 *  `seconds`, or until a signal ends it (SIGTERM on macOS, TerminateProcess on Windows), holding
 *  `allocMb` MB it wrote (macOS only). */
export function placeStandIn(to, { seconds = 600, allocMb = 0, platform = process.platform } = {}) {
    fs.mkdirSync(path.dirname(to), { recursive: true })
    if (platform === "win32") {
        if (allocMb) throw new Error("placeStandIn: allocMb is macOS only")
        fs.copyFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "PING.EXE"), to)
        return { exe: to, args: ["-n", String(seconds), "127.0.0.1"] }
    }
    const src = `${to}.stand-in.c`
    fs.writeFileSync(src, IDLE_C)
    try { execFileSync("cc", ["-O2", "-o", to, src], { stdio: ["ignore", "ignore", "pipe"] }) } finally { fs.rmSync(src, { force: true }) }
    return { exe: to, args: allocMb ? [String(seconds), String(allocMb)] : [String(seconds)] }
}
