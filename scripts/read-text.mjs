// read-text.mjs: a tracked text file, read the same on every checkout.
//
// Git for Windows checks text out with CRLF line endings (core.autocrlf=true),
// so a gate that matches a tracked file against "\n" passes on the Mac and
// fails on the PC. Every gate and self-check that reads tracked text reads it
// here, with each "\r\n" turned back into "\n". A read for a byte hash or a
// byte copy keeps the raw file: it compares a build with its own checkout.
//
//   import { readText } from "./read-text.mjs"
//   const text = readText(path)
//
// presend.mjs runs every gate both platforms run on a CRLF checkout of the
// merged tree too, so a read that bypasses this goes red on the Mac.

import { readFileSync } from "node:fs"

export function readText(file) {
    return readFileSync(file, "utf8").replace(/\r\n/g, "\n")
}
