#!/usr/bin/env node
// A file-mode test bundle (./test.sh --filter a,b and --affected) imports its
// files in the order js/tests/index.tsx registers them, the order a full run
// uses. The filter's own order (alphabetical for --affected) let a test that
// must run early, such as document-save-request before any App mount (#1403),
// go red only when a later-registered file sorted ahead of it (#1450).
// Unregistered files keep their filter order, after every registered one.
//
//   node scripts/test-file-order.mjs --self-check
import { readFileSync, realpathSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const INDEX = join(dirname(fileURLToPath(import.meta.url)), "..", "js", "tests", "index.tsx")

/** `files` are bundle names without extension ("app-boot.test"). */
export function orderByIndex(files, indexText = readFileSync(INDEX, "utf8")) {
    const position = new Map()
    for (const m of indexText.matchAll(/^import\s+"\.\/([^"]+)"/gm)) {
        if (!position.has(m[1])) position.set(m[1], position.size)
    }
    const rank = (f) => position.get(f) ?? Infinity
    return files
        .map((f, i) => ({ f, i }))
        .sort((a, b) => rank(a.f) - rank(b.f) || a.i - b.i)
        .map(({ f }) => f)
}

function selfCheck() {
    const index = 'import "./b.test"\n// import "./x.test"\nimport "./a.test"\nimport "./c.test"\nimport "./bootstrap"\n'
    const cases = [
        [["a.test", "b.test"], ["b.test", "a.test"], "index order wins over filter order"],
        [["c.test", "a.test", "b.test"], ["b.test", "a.test", "c.test"], "three files"],
        [["z.test", "a.test", "y.test"], ["a.test", "z.test", "y.test"], "unregistered last, in filter order"],
        [["x.test", "b.test"], ["b.test", "x.test"], "a commented-out import is not registered"],
        [[], [], "empty"],
    ]
    let failed = 0
    for (const [input, want, what] of cases) {
        const got = orderByIndex(input, index)
        if (JSON.stringify(got) !== JSON.stringify(want)) {
            failed++
            console.error(`test-file-order: ${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
        }
    }
    // The real index: the order pin from #1403 against a file registered later.
    const real = orderByIndex(["app-boot.test", "document-save-request.test"])
    if (real[0] !== "document-save-request.test") {
        failed++
        console.error(`test-file-order: the real index.tsx: got ${JSON.stringify(real)}, want document-save-request.test first`)
    }
    const build = readFileSync(join(dirname(INDEX), "..", "build.js"), "utf8")
    if (!/orderByIndex\(/.test(build)) {
        failed++
        console.error("test-file-order: js/build.js does not call orderByIndex, so file mode runs in filter order")
    }
    if (failed) process.exit(1)
    console.log("test-file-order: self-check passed")
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
if (isMain && process.argv.includes("--self-check")) selfCheck()
