// The app carries its third-party notices where the licences need them, with
// the binaries (#886): Contents/Resources on the Mac, beside Magerie.exe on
// Windows. The harness runs a copy of the built app, so this reads the file
// that ships, and checks it against third-party/manifest.json.

import { describe, test, expect, repoPath } from "./framework"

const NOTICES = "THIRD-PARTY-NOTICES.txt"
const RULE = "=".repeat(80)
const IS_WINDOWS = typeof magerie !== "undefined" && magerie.platform === "windows"

interface Component { id: string; name: string; version?: string; ships?: string }

function read(path: string): string {
    const r = magerie.fs.readFile(path)
    if (!r.ok) throw new Error(`third-party notices: cannot read ${path}: ${r.error.message}`)
    return r.value
}

/** Where the built app keeps them: the folder that holds the executable on
 *  Windows (Resources\ sits beside it), the bundle's Resources on the Mac. */
function shippedPath(): string {
    const res = magerie.fs.bundleResourceDir
    return IS_WINDOWS ? magerie.fs.join(res, "..", NOTICES) : magerie.fs.join(res, NOTICES)
}

const titleOf = (c: Component) => c.version ? `${c.name} ${c.version}` : c.name

describe("third-party notices ship with the app (#886)", () => {
    test("every part the build ships is listed, each with its license in full", () => {
        expect(magerie.fs.bundleResourceDir.length > 0).toBe(true)
        const text = read(shippedPath())
        const lines = text.split("\n")
        expect(lines[0]).toBe("Third-party software in Magerie")
        const firstRule = lines.indexOf(RULE)
        expect(firstRule > 0).toBe(true)
        const listed = lines.slice(0, firstRule).filter(l => l.startsWith("    ")).map(l => l.trim())

        const manifest = JSON.parse(read(repoPath("third-party/manifest.json"))) as { components: Component[]; npm?: Record<string, unknown> }
        const always = manifest.components.filter(c => !c.ships).map(titleOf)
        expect(always.filter(t => !listed.includes(t))).toEqual([])
        // npm packages come from the bundle; react is always in it, and every "npm" entry is.
        expect(listed.some(t => t.startsWith("react "))).toBe(true)
        expect(Object.keys(manifest.npm ?? {}).filter(n => !listed.some(t => t.startsWith(`${n} `)))).toEqual([])

        // Optional parts appear exactly when this build carries them.
        const shipped = (part: string) => manifest.components.filter(c => c.ships === part).map(titleOf)
        const beside = (file: string) => magerie.fs.exists(magerie.fs.join(magerie.fs.bundleResourceDir, "..", file))
        const expectPart = (part: string, present: boolean) => {
            for (const t of shipped(part)) expect(`${t}: ${listed.includes(t)}`).toBe(`${t}: ${present}`)
        }
        if (IS_WINDOWS) {
            expectPart("sparkle", false)
            expectPart("onnxruntime", beside("onnxruntime.dll"))
            expectPart("conpty", beside("conpty.dll"))
            // Linked in, so no file beside the app: the speech engine answers for it.
            expectPart("sherpa-onnx", magerie.voice.availability() === "")
        } else {
            expectPart("sparkle", magerie.fs.exists(magerie.fs.join(magerie.fs.bundleResourceDir, "..", "Frameworks", "Sparkle.framework")))
            for (const part of ["velopack", "onnxruntime", "conpty", "sherpa-onnx"]) expectPart(part, false)
        }

        // Each listed part has its own section: the rule, its title, a URL, a
        // License line, then the text, which is never empty.
        for (const t of listed) {
            const at = lines.findIndex((l, i) => l === t && lines[i - 1] === RULE)
            expect(`${t}: ${at > 0}`).toBe(`${t}: true`)
            expect(lines[at + 2].startsWith("License: ")).toBe(true)
            const end = lines.indexOf(RULE, at + 1)
            const body = lines.slice(at + 4, end < 0 ? lines.length : end).join("\n").trim()
            expect(`${t}: ${body.length > 20}`).toBe(`${t}: true`)
        }
    })
})
