// Claude Code registration from a Windows profile whose name is outside the
// ANSI code page (#926 A11). The CLI path and the helper path in the JSON must
// reach the CLI as typed: CreateProcessA / GetFileAttributesA read the UTF-8
// bytes as ANSI, so the CLI under such a profile was never found, and its argv
// would have been mojibake. The fixture CLI records each call's argv as UTF-16.
import { describeIf, test, expect, afterEach, wallSleep } from "./framework"
import { isWindowsPlatform } from "../src/utils"

const ON_WINDOWS = isWindowsPlatform()
// Cyrillic and CJK are outside every Western ANSI code page; é is inside 1252.
const PROFILE = "Профиль 日本 é"
const PORT = 45678

interface Outcome { ok: boolean; code: string; detail: string; cliPath?: string }

interface Fixture { home: string; agentDir: string; cli: string; argsFile: string }

async function outcomeOf(start: (cb: (o: Outcome) => void) => boolean): Promise<Outcome> {
    let got: Outcome | null = null
    expect(start(o => { got = o })).toBe(true)
    const begin = Date.now()
    while (!got && Date.now() - begin < 20000) await wallSleep(20)
    expect(got !== null).toBe(true)
    return got!
}

function argsLines(f: Fixture): string[] {
    const r = magerie.fs.readFileBuffer(f.argsFile)
    expect(r.ok).toBe(true)
    if (!r.ok) return []
    const units = new Uint16Array(r.value, 0, Math.floor(r.value.byteLength / 2))
    let text = ""
    for (let i = 0; i < units.length; i++) text += String.fromCharCode(units[i])
    return text.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0)
}

describeIf(ON_WINDOWS, "Claude Code registration from a non-ASCII profile (#926 A11)", () => {
    const roots: string[] = []
    afterEach(() => {
        magerie.mcp._setClaudeRootsForTests()
        for (const r of roots.splice(0)) if (magerie.fs.exists(r)) magerie.fs.deleteRecursive(r)
    })

    function fixture(profile = PROFILE): Fixture {
        const fs = magerie.fs
        const root = fs.join(fs.tempDir, `magerie-a11-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        roots.push(root)
        const home = fs.join(root, profile)
        const local = fs.join(home, ".claude", "local")
        expect(fs.mkdir(local, true).ok).toBe(true)
        const cli = fs.join(local, "claude.cmd")
        const argsFile = fs.join(local, "args.txt")
        // Succeeds as `claude mcp ...` does, after appending its argv to args.txt as UTF-16:
        // a cmd /u child echoes it, so no code page stands between the argv and the file.
        const script = "@echo off\r\nset \"A11ARGS=%*\"\r\n\"%ComSpec%\" /d /u /v:on /c \"echo(!A11ARGS!\" >> \"%~dp0args.txt\"\r\nexit /b 0\r\n"
        expect(fs.writeFile(cli, script).ok).toBe(true)
        const agentDir = fs.join(home, ".magerie")
        magerie.mcp._setClaudeRootsForTests(home, fs.join(root, "AppData"), agentDir)
        return { home, agentDir, cli, argsFile }
    }

    async function registersFrom(profile: string): Promise<void> {
        const f = fixture(profile)
        const o = await outcomeOf(cb => magerie.mcp.registerClaudeCode(PORT, cb))
        expect(`${o.code} ${o.detail}`).toBe("registered ")
        expect(o.cliPath).toBe(f.cli)
        // No magerie entry in the profile's .claude.json: one add, no remove first.
        const lines = argsLines(f)
        expect(lines.length).toBe(1)
        expect(lines[0].startsWith("mcp add-json magerie --scope user ")).toBe(true)
        // The JSON carries the helper path escaped (each backslash doubled), non-ASCII as is.
        const helper = JSON.stringify(magerie.fs.join(f.agentDir, "mcp-auth-helper.cmd")).slice(1, -1)
        expect(lines[0].includes(helper)).toBe(true)
        expect(lines[0].includes(`127.0.0.1:${PORT}/mcp`)).toBe(true)
    }

    // The fixture's own control: an ASCII profile registered before the fix too.
    test("an ASCII profile: the CLI is found, and gets the helper path", () => registersFrom("Profile A11"))

    test("a non-ASCII profile: the CLI is found, and gets the helper path as typed", () => registersFrom(PROFILE))

    test("a non-ASCII profile: unregistering finds the same CLI", async () => {
        const f = fixture()
        // Magerie's own entry, its helper path non-ASCII: read back from the
        // profile's .claude.json as Magerie's, so it is removed.
        const entry = { type: "http", url: `http://127.0.0.1:${PORT}/mcp`, headersHelper: magerie.fs.join(f.agentDir, "mcp-auth-helper.cmd") }
        expect(magerie.fs.writeFile(magerie.fs.join(f.home, ".claude.json"), JSON.stringify({ mcpServers: { magerie: entry } })).ok).toBe(true)
        const o = await outcomeOf(cb => magerie.mcp.unregisterClaudeCode(cb))
        expect(`${o.code} ${o.detail}`).toBe("removed ")
        expect(o.cliPath).toBe(f.cli)
        expect(argsLines(f)).toEqual(["mcp remove magerie --scope user"])
    })

    test("a fixture profile with no CLI is not-found, never this machine's claude", async () => {
        const fs = magerie.fs
        const root = fs.join(fs.tempDir, `magerie-a11-empty-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        roots.push(root)
        const home = fs.join(root, PROFILE)
        expect(fs.mkdir(home, true).ok).toBe(true)
        magerie.mcp._setClaudeRootsForTests(home, fs.join(root, "AppData"), fs.join(home, ".magerie"))
        const o = await outcomeOf(cb => magerie.mcp.registerClaudeCode(PORT, cb))
        expect(o.code).toBe("cli-not-found")
        expect(o.cliPath).toBe(undefined)
    })
}, { platformGated: !ON_WINDOWS })
