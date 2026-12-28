// The two launchers say the same thing: every usage line in the sh script's
// help (assets/terminal/bin/magerie) has a twin in magerie-launcher.ps1's
// help with the same options, and each option the help names is parsed by
// that launcher. A flag added to one launcher only (picture's --wire,
// --checker and --clip were, on Windows) fails here on either platform.
// A verb Windows does not have yet is named below with its reason.

import { describe, test, expect, repoPath } from "./framework"

// Verbs the sh launcher has and the Windows one does not, each with why.
const WINDOWS_NOT_YET: Record<string, string> = {
    "export-take": "needs --export-job on Windows (docs/design/headless.md section 4)",
}

function source(name: string): string {
    const read = magerie.fs.readFile(repoPath(`assets/terminal/bin/${name}`))
    if (!read.ok) throw new Error(`launcher parity: cannot read assets/terminal/bin/${name}`)
    return read.value
}

/** Usage lines by key ("picture", "picture --board"), each with the options it names. */
function usage(text: string): Map<string, Set<string>> {
    const lines = new Map<string, Set<string>>()
    for (const line of text.split(/\r?\n/)) {
        const m = /^ {2}magerie (\S+(?: --[a-z-]+)?)/.exec(line)
        if (!m) continue
        const flags = lines.get(m[1]) ?? new Set<string>()
        for (const f of line.match(/--[a-z][a-z-]*/g) ?? []) flags.add(f)
        lines.set(m[1], flags)
    }
    return lines
}

describe("the sh launcher and magerie-launcher.ps1 offer the same commands", () => {
    const sh = source("magerie")
    const ps = source("magerie-launcher.ps1")
    const shUsage = usage(sh)
    const psUsage = usage(ps)

    test("both helps list commands (liveness)", () => {
        expect(shUsage.has("picture")).toBe(true)
        expect(psUsage.has("picture")).toBe(true)
        expect(shUsage.get("picture")!.has("--oversample")).toBe(true)
    })

    test("every usage line has a twin with the same options", () => {
        const diffs: string[] = []
        for (const [key, flags] of shUsage) {
            const verb = key.split(" ")[0]
            const twin = psUsage.get(key)
            if (!twin) {
                if (!(verb in WINDOWS_NOT_YET)) diffs.push(`${key}: not in magerie-launcher.ps1's help`)
                continue
            }
            for (const f of flags) if (!twin.has(f)) diffs.push(`${key}: ${f} only in the sh help`)
            for (const f of twin) if (!flags.has(f)) diffs.push(`${key}: ${f} only in the ps1 help`)
        }
        for (const key of psUsage.keys()) if (!shUsage.has(key)) diffs.push(`${key}: only in magerie-launcher.ps1's help`)
        expect(diffs).toEqual([])
    })

    test("a verb named as not yet on Windows is still missing there (drop it when it lands)", () => {
        for (const verb of Object.keys(WINDOWS_NOT_YET)) {
            expect(shUsage.has(verb)).toBe(true)
            expect(psUsage.has(verb)).toBe(false)
        }
    })

    test("picture parses each option its help names, in both launchers", () => {
        const missing: string[] = []
        for (const f of psUsage.get("picture")!) {
            if (!ps.includes(`$a -eq "${f}"`)) missing.push(`ps1: ${f}`)
        }
        for (const f of shUsage.get("picture")!) {
            if (!new RegExp(`(^|\\s|\\|)${f}\\)`, "m").test(sh)) missing.push(`sh: ${f}`)
        }
        expect(missing).toEqual([])
    })

    test("mesh <node> check parses --symmetry and --hidden in both launchers, and reads the ?check resource", () => {
        expect(shUsage.get("mesh")).toEqual(new Set(["--symmetry", "--hidden"]))
        expect(psUsage.get("mesh")).toEqual(new Set(["--symmetry", "--hidden"]))
        for (const f of ["--symmetry", "--hidden"]) {
            expect(new RegExp(`(^|\\s)${f}\\)`, "m").test(sh)).toBe(true)
            expect(ps.includes(`$opt -eq "${f}"`)).toBe(true)
        }
        expect(sh.includes("/mesh/$(json_str \"$node\")?check$sym$hid")).toBe(true)
        expect(ps.includes(`"magerie://window/main/mesh/" + $node + "?check" + $sym + $hid`)).toBe(true)
    })
})
