// Agent plan item 19 (review A4): a pointer file for agents next to
// Magerie.exe on Windows. Windows cold agents in a Terminal node listed the
// install folder first (2 of 3), and PowerShell's table output hid the
// listening port from them, so P1's pointer (GET /) was reachable only by
// luck. AGENTS.txt carries the same pointer where they look.
//   - the asset names the command relative to its own folder and the header
//     helper, and reads as user-facing copy (no em dash);
//   - on Windows the build puts it next to the exe (CMake POST_BUILD), which
//     is the folder the Velopack payload and the Steam depot ship.

import { describe, describeIf, test, expect, repoPath } from "./framework"
import { isWindowsPlatform } from "../src/utils"

function assetText(): string {
    const r = magerie.fs.readFile(repoPath("assets/install/AGENTS.txt"))
    if (!r.ok) throw new Error(`AGENTS.txt: ${r.error.message}`)
    return r.value
}

describe("Agent plan 19: AGENTS.txt says where the magerie command is", () => {
    test("the asset names the command relative to its folder, the board verbs and the MCP header helper", () => {
        const text = assetText()
        expect(text.includes("Resources\\bin\\magerie.cmd help")).toBe(true)
        expect(text.includes("Resources\\bin\\magerie.cmd board")).toBe(true)
        expect(text.includes("Settings > Integrations > Agent Server")).toBe(true)
    })

    // Agents list this folder from ELSEWHERE, and their shell is PowerShell,
    // where %USERPROFILE% does not expand.
    test("it says how to form the full path, and gives the helper for cmd AND PowerShell", () => {
        const text = assetText().replace(/\s+/g, " ")
        expect(text.includes("put this folder's full path in front")).toBe(true)
        expect(text.includes("%USERPROFILE%\\.magerie\\mcp-auth-helper.cmd (cmd)")).toBe(true)
        expect(text.includes("$env:USERPROFILE\\.magerie\\mcp-auth-helper.cmd (PowerShell)")).toBe(true)
        expect(text.includes(".magerie\\run\\<pid>.info in your user folder")).toBe(true)
    })

    // Item 19 re-measure: 4 of 4 Windows agents' first inline-JSON call failed
    // ("request body is not JSON"); every one recovered through a file or stdin.
    test("it says to pass tool arguments as @file or on stdin, not inline", () => {
        const text = assetText().replace(/\s+/g, " ")
        expect(text.includes("Pass tool arguments as a file or on stdin, not inline")).toBe(true)
        expect(text.includes("magerie.cmd call <tool> @args.json")).toBe(true)
        expect(text.includes("\"-\" in place of the file")).toBe(true)
    })

    test("it claims no runtime state beyond 'running with its Agent Server on'", () => {
        const text = assetText().toLowerCase().replace(/\s+/g, " ")
        expect(text.includes("must be running with its agent server on")).toBe(true)
        // No default or current-state claims ("it is on", "by default").
        expect(text.includes("by default")).toBe(false)
        expect(text.includes("it is on")).toBe(false)
    })

    // Agents that met the Agent Server recipe first never found the headless
    // build, which needs no running app and no setting.
    test("it names magerie run first, before the Agent Server", () => {
        const text = assetText()
        const run = text.indexOf("Resources\\bin\\magerie.cmd run build.js")
        expect(run > 0).toBe(true)
        expect(text.includes("Resources\\bin\\magerie.cmd run --types")).toBe(true)
        expect(run < text.indexOf("Settings > Integrations > Agent Server")).toBe(true)
    })

    test("it names the picture checks a run script does, and run --help for the recipe", () => {
        const text = assetText().replace(/\s+/g, " ")
        expect(text.includes("Measuring pictures (files or nodes) is one call each")).toBe(true)
        expect(text.includes("stats({ file: \"a.png\" }, { box:")).toBe(true)
        expect(text.includes("Resources\\bin\\magerie.cmd run --help")).toBe(true)
    })

    test("it is user-facing copy: no em dash", () => {
        expect(assetText().includes("—")).toBe(false)
    })
})

describeIf(isWindowsPlatform(), "Agent plan 19: the Windows build puts AGENTS.txt next to Magerie.exe", () => {
    test("AGENTS.txt sits in the exe's folder, beside Resources\\bin\\magerie.cmd", () => {
        const exeDir = magerie.fs.dirname(magerie.fs.bundleResourceDir)
        const pointer = magerie.fs.join(exeDir, "AGENTS.txt")
        expect(magerie.fs.exists(pointer)).toBe(true)
        expect(magerie.fs.exists(magerie.fs.join(exeDir, "Resources", "bin", "magerie.cmd"))).toBe(true)
        const shipped = magerie.fs.readFile(pointer)
        expect(shipped.ok ? shipped.value : "").toBe(assetText())
    })
}, { platformGated: magerie.platform !== "windows" })
