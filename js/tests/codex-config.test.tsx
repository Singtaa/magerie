/**
 * Codex's config.toml, written natively (src/core/codexconfig): Magerie's one
 * [mcp_servers.magerie] table goes in or out and every other byte of the
 * person's file stays. Real files in a scratch Codex
 * folder, through the binding the app menu uses (magerie.mcp.connectCodex /
 * disconnectCodex); the real ~/.codex is never touched.
 */

import { describe, describeIf, test, expect, settle, afterEach } from "./framework"
import type { ClaudeRegisterOutcome } from "../src/magerie"
import { removeCodexConnection, getCodexConnectionStatus } from "../src/mcp"
import { _resetCodexConnectionForTests } from "../src/mcp/testing"

type Outcome = { ok: boolean; code: string; detail: string; path: string }

const WIN = typeof magerie !== "undefined" && magerie.platform === "windows"
const PORT = 47613

let root = ""
let codexDir = ""
let config = ""

function scratch(tag: string, withCodex = true): void {
    root = magerie.fs.join(magerie.fs.tempDir, `magerie-codex-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    codexDir = magerie.fs.join(root, ".codex")
    config = magerie.fs.join(codexDir, "config.toml")
    if (withCodex) magerie.fs.mkdir(codexDir, true)
    magerie.mcp._setCodexRootsForTests(codexDir, magerie.fs.join(root, ".magerie"))
}

async function run<T = Outcome>(what: string, start: (cb: (r: T) => void) => boolean): Promise<T> {
    let out: T | null = null
    expect(start(r => { out = r })).toBe(true)
    await settle(what, () => out !== null)
    return out!
}
const codexConnect = (port = PORT) => run(`connect on ${port}`, cb => magerie.mcp.connectCodex(port, cb))
const codexDisconnect = () => run("disconnect", cb => magerie.mcp.disconnectCodex(cb))

const read = (path = config) => { const r = magerie.fs.readFile(path); return r.ok ? r.value : null }
const write = (text: string, path = config) => { expect(magerie.fs.writeFile(path, text).ok).toBe(true) }

function table(port = PORT, eol = "\n"): string {
    const helper = magerie.fs.join(root, ".magerie", WIN ? "mcp-auth-helper.cmd" : "mcp-auth-helper.sh")
    const quoted = WIN ? `\\"${helper.replace(/\\/g, "\\\\")}\\"` : `'${helper}'`
    return `[mcp_servers.magerie]${eol}url = "http://127.0.0.1:${port}/mcp"${eol}http_headers_helper = "${quoted}"${eol}`
}

describe("Codex's config.toml: Magerie's table in and out, the rest byte for byte", () => {
    afterEach(() => { magerie.mcp._setCodexRootsForTests() })

    test("no config.toml: Connect makes one with the table; Disconnect leaves an empty file", async () => {
        scratch("missing")
        const r = await codexConnect()
        expect(r).toEqual({ ok: true, code: "written", detail: "", path: config })
        expect(read()).toBe(table())
        expect((await codexDisconnect()).code).toBe("removed")
        expect(read()).toBe("")
    })

    test("a person's file with comments and odd spacing: only the table changes, in and out", async () => {
        scratch("theirs")
        const theirs = "# my Codex\nmodel   =   \"o4-mini\"   # fast\n\n[profiles.slow]\nmodel = 'o3'\n\n[mcp_servers.docs]\ncommand = \"docs-mcp\"\nargs = [ \"--quiet\" ]\n"
        write(theirs)
        expect((await codexConnect()).code).toBe("written")
        expect(read()).toBe(`${theirs}\n${table()}`)
        expect((await codexConnect()).code).toBe("unchanged")
        expect((await codexDisconnect()).code).toBe("removed")
        expect(read()).toBe(theirs)
        expect((await codexDisconnect()).code).toBe("not-there")
        expect(read()).toBe(theirs)
    })

    test("the port moved: the url and helper change where they stand; Disconnect leaves the person's sub-table", async () => {
        scratch("moved")
        const before = "a = 1\n\n"
        const after = "\n[other]\nb = 2\n"
        const env = "\n[mcp_servers.magerie.env]\nX = \"1\"\n"
        write(`${before}${table(7000)}${env}${after}`)
        // Magerie never writes a sub-table: the person's stays on Connect,
        // and Disconnect will not take it out with the table (Codex review
        // low 11): the table is left, and said.
        expect((await codexConnect()).code).toBe("written")
        expect(read()).toBe(`${before}${table()}${env}${after}`)
        const off = await codexDisconnect()
        expect(off.code).toBe("theirs")
        expect(off.detail.includes("env")).toBe(true)
        expect(read()).toBe(`${before}${table()}${env}${after}`)
    })

    test("CRLF, no final newline and a BOM are kept", async () => {
        scratch("bytes")
        write("\uFEFFa = 1\r\nb = 2")
        expect((await codexConnect()).code).toBe("written")
        // No final newline before, none after: the table's last line has no CRLF.
        expect(read()).toBe(`\uFEFFa = 1\r\nb = 2\r\n\r\n${table(PORT, "\r\n").slice(0, -2)}`)
        expect((await codexDisconnect()).code).toBe("removed")
        expect(read()).toBe("\uFEFFa = 1\r\nb = 2")
    })

    test("someone else's magerie entry is named and left alone, in both directions", async () => {
        scratch("foreign")
        const theirs = "[mcp_servers.magerie]\ncommand = \"my-own-magerie\"\n"
        write(theirs)
        const c = await codexConnect()
        expect(c.ok).toBe(false)
        expect(c.code).toBe("foreign")
        expect(c.detail.length).toBeGreaterThan(0)
        expect((await codexDisconnect()).code).toBe("foreign")
        expect(read()).toBe(theirs)
        // Another URL is someone else's too.
        write("[mcp_servers.magerie]\nurl = \"https://example.com/mcp\"\n")
        expect((await codexConnect()).code).toBe("foreign")
    })

    test("a file that is not TOML: the parse error is said and nothing is written", async () => {
        scratch("broken")
        const broken = "model = \"o4-mini\"\n[mcp_servers\n"
        write(broken)
        const r = await codexConnect()
        expect(r.code).toBe("unparseable")
        expect(/^line 2, column \d+: /.test(r.detail)).toBe(true)
        expect(read()).toBe(broken)
    })

    test("no Codex folder: Codex is not installed, and the folder is not made", async () => {
        scratch("nocodex", false)
        const r = await codexConnect()
        expect(r.code).toBe("no-codex")
        expect(r.detail).toBe(`No Codex folder at ${codexDir}.`)
        expect(magerie.fs.exists(codexDir)).toBe(false)
        expect((await codexDisconnect()).code).toBe("no-codex")
    })

    test("a bad port is refused before any file is read", () => {
        scratch("badport")
        expect(magerie.mcp.connectCodex(80, () => {})).toBe(false)
        expect(magerie.mcp.connectCodex(70000, () => {})).toBe(false)
    })

    // A teardown that cleared its roots with a Connect switch
    // still on registered the suite's server with the person's Claude Code and
    // Codex. With no roots set, a --test process gets its own empty profile.
    test("no roots set: the test process's own scratch profile, never the person's", async () => {
        magerie.mcp._setCodexRootsForTests()
        const codex = await codexConnect()
        expect(codex.code).toBe("no-codex")
        expect(codex.detail.startsWith(`No Codex folder at ${magerie.fs.tempDir}`)).toBe(true)
        expect((await codexDisconnect()).code).toBe("no-codex")

        magerie.mcp._setClaudeRootsForTests()
        const claude = await run<ClaudeRegisterOutcome>("register with Claude Code", cb => magerie.mcp.registerClaudeCode(PORT, cb))
        expect(claude.code).toBe("cli-not-found")
        expect((await run<ClaudeRegisterOutcome>("unregister from Claude Code", cb => magerie.mcp.unregisterClaudeCode(cb))).code).toBe("cli-not-found")
    })
})

// The Codex review of Connect: nothing of Magerie's may
// change or remove an entry it cannot prove it wrote, and no write may lose
// an edit someone else made since Magerie read the file.
describe("Codex's config.toml: only Magerie's own table, and no lost update", () => {
    afterEach(() => {
        magerie.mcp._setCodexRootsForTests()
        magerie.mcp._setCodexRaceForTests("")
        magerie.fs._raceNextReplaceForTests("", "")
        magerie.mcp._setOtherInstanceForTests(0, 0)
    })

    test("a dev launch (MAGERIE_MCP_PORT) never takes the table out: Settings' off switch included (medium 5)", async () => {
        scratch("dev-launch")
        const was = `a = 1\n\n${table()}`
        write(was)
        _resetCodexConnectionForTests()
        try {
            magerie.mcp._setEnvPortForTests(47612)
            removeCodexConnection()
            expect(getCodexConnectionStatus().state).toBe("idle")
            expect(read()).toBe(was)
            // Liveness: off a dev launch the same call takes it out.
            magerie.mcp._setEnvPortForTests(-1)
            removeCodexConnection()
            await settle("the table out", () => getCodexConnectionStatus().state === "removed")
            expect(read()).toBe("a = 1\n")
        } finally {
            magerie.mcp._setEnvPortForTests(-1)
            _resetCodexConnectionForTests()
        }
    })

    test("Magerie's table on a port another live Magerie serves stays that one's (high 3)", async () => {
        scratch("kept")
        const was = `a = 1\n\n${table(7000)}`
        write(was)
        magerie.mcp._setOtherInstanceForTests(7000, 4242)
        const r = await codexConnect()
        expect(r.ok).toBe(true)
        expect(r.code).toBe("kept")
        expect(read()).toBe(was)
        // That Magerie gone: the port is free, and this one takes the table.
        magerie.mcp._setOtherInstanceForTests(0, 0)
        expect((await codexConnect()).code).toBe("written")
        expect(read()).toBe(`a = 1\n\n${table()}`)
    })

    test("a magerie table with a loopback URL and another helper is someone else's (high 4)", async () => {
        scratch("lookalike")
        const theirs = "[mcp_servers.magerie]\nurl = \"http://127.0.0.1:7896/mcp\"\nhttp_headers_helper = \"'/scratch/other-mcp-auth-helper.sh'\"\n"
        write(theirs)
        expect((await codexConnect()).code).toBe("foreign")
        expect(read()).toBe(theirs)
        expect((await codexDisconnect()).code).toBe("foreign")
        expect(read()).toBe(theirs)
    })

    test("an edit landing between Connect's read and its write is kept (high 2)", async () => {
        scratch("race-connect")
        write("a = 1\n")
        const docs = "\n[mcp_servers.docs]\ncommand = \"docs-mcp\"\n"
        magerie.mcp._setCodexRaceForTests(docs)
        expect((await codexConnect()).code).toBe("written")
        expect(read()).toBe(`a = 1\n${docs}\n${table()}`)
    })

    test("an edit landing between Disconnect's read and its write is kept (high 2)", async () => {
        scratch("race-disconnect")
        write(`a = 1\n\n${table()}`)
        const docs = "\n[mcp_servers.docs]\ncommand = \"docs-mcp\"\n"
        magerie.mcp._setCodexRaceForTests(docs)
        expect((await codexDisconnect()).code).toBe("removed")
        expect(read()).toBe(`a = 1\n${docs}`)
    })

    test("a key the person added to Magerie's table, and its comment, stay when the port moves (low 11)", async () => {
        scratch("extra-key")
        const theirs = "# off for now\nenabled = false\n"
        write(`a = 1\n\n${table(7000)}${theirs}`)
        expect((await codexConnect()).code).toBe("written")
        expect(read()).toBe(`a = 1\n\n${table()}${theirs}`)
        expect((await codexConnect()).code).toBe("unchanged")
    })

    test("an edit landing after the write's final compare, before its replace, is kept (high 2)", async () => {
        for (const [what, start, go, end] of [
            // Starts are made after scratch(): table() names this case's helper.
            ["connect", () => "a = 1\n", codexConnect, (docs: string) => `a = 1\n${docs}\n${table()}`],
            ["disconnect", () => `a = 1\n\n${table()}`, codexDisconnect, (docs: string) => `a = 1\n${docs}`],
        ] as const) {
            scratch(`late-race-${what}`)
            write(start())
            const docs = "\n[mcp_servers.docs]\ncommand = \"docs-mcp\"\n"
            magerie.fs._raceNextReplaceForTests(docs)
            const r = await go()
            expect(r.code).toBe(what === "connect" ? "written" : "removed")
            expect(read()).toBe(end(docs))
        }
    })

    test("two writes landing while Magerie replaces the file: neither is lost, one stands and the other is kept beside it, named (high 2, round 3)", async () => {
        scratch("two-writes")
        write("a = 1\n")
        const first = "\n[mcp_servers.docs]\ncommand = \"docs-mcp\"\n"
        const second = "\n[mcp_servers.more]\ncommand = \"more-mcp\"\n"
        magerie.fs._raceNextReplaceForTests(first, second)
        const r = await codexConnect()
        expect(r.ok).toBe(false)
        const list = magerie.fs.readDir(codexDir, { includeHidden: true })
        const beside = list.ok ? list.value.filter(e => e.path !== config).map(e => e.path) : []
        expect(beside.length).toBe(1)
        const all = [read() ?? "", read(beside[0]) ?? ""]
        expect(all.some(c => c.includes("docs-mcp"))).toBe(true)
        expect(all.some(c => c.includes("more-mcp"))).toBe(true)
        expect(r.detail.includes(beside[0])).toBe(true)
    })

    test("config.toml deleted while Magerie puts a displaced write back: it stays deleted, the write kept beside it, named (round 4)", async () => {
        scratch("deleted-in-recovery")
        write(`a = 1\n\n${table()}`)
        const docs = "\n[mcp_servers.docs]\ncommand = \"docs-mcp\"\n"
        magerie.fs._raceNextReplaceForTests(docs, "", true)
        const r = await codexDisconnect()
        expect(r.ok).toBe(false)
        expect(read()).toBe(null)
        const list = magerie.fs.readDir(codexDir, { includeHidden: true })
        const beside = list.ok ? list.value.map(e => e.path) : []
        expect(beside.length).toBe(1)
        expect((read(beside[0]) ?? "").includes("docs-mcp")).toBe(true)
        expect(r.detail.includes(beside[0])).toBe(true)
    })

    test("Disconnect from a second Magerie leaves the table the first one serves (high 3)", async () => {
        scratch("kept-disconnect")
        const was = `a = 1\n\n${table(7000)}`
        write(was)
        magerie.mcp._setOtherInstanceForTests(7000, 4242)
        const r = await codexDisconnect()
        expect(r.ok).toBe(true)
        expect(r.code).toBe("kept")
        expect(read()).toBe(was)
        // The app's own path: idle, and the reason said.
        _resetCodexConnectionForTests()
        try {
            removeCodexConnection()
            await settle("the removal answered", () => getCodexConnectionStatus().state !== "removing")
            expect(getCodexConnectionStatus().state).toBe("idle")
            expect((getCodexConnectionStatus().detail ?? "").includes("other Magerie")).toBe(true)
            expect(read()).toBe(was)
        } finally { _resetCodexConnectionForTests() }
    })

    test("a comment on the url line stays when the port moves; Disconnect leaves a key of the person's (low 11)", async () => {
        scratch("comment")
        const t = table(7000).replace(/(url = "[^"]*")/, "$1   # set by Magerie")
        const theirs = "enabled = false\n"
        write(`a = 1\n\n${t}${theirs}`)
        expect((await codexConnect()).code).toBe("written")
        const moved = table().replace(/(url = "[^"]*")/, "$1   # set by Magerie")
        expect(read()).toBe(`a = 1\n\n${moved}${theirs}`)
        const off = await codexDisconnect()
        expect(off.code).toBe("theirs")
        expect(off.detail.includes("enabled")).toBe(true)
        expect(read()).toBe(`a = 1\n\n${moved}${theirs}`)
    })

    test("Disconnect leaves a table holding a comment of the person's; Connect keeps the comment after a value over two lines (low 11, round 3)", async () => {
        scratch("note")
        const [head, url, helper] = table().split("\n")
        for (const theirs of [
            [head, url, "# my note", helper, ""].join("\n"),
            [`${head}   # mine`, url, helper, ""].join("\n"),
            [head, `${url} # mine`, helper, ""].join("\n"),
        ]) {
            write(`a = 1\n\n${theirs}`)
            const off = await codexDisconnect()
            expect(off.code).toBe("theirs")
            expect(read()).toBe(`a = 1\n\n${theirs}`)
        }
        scratch("multiline")
        const long = table(7000).replace(/url = "([^"]*)"/, 'url = """\n$1"""   # mine')
        write(`a = 1\n\n${long}`)
        expect((await codexConnect()).code).toBe("written")
        expect(read()).toBe(`a = 1\n\n${table().replace(/(url = "[^"]*")/, "$1   # mine")}`)
    })

    test("Connect then Disconnect gives back a file ending in blank lines byte for byte (low 11)", async () => {
        for (const theirs of ["a = 1\n\n\n", "a = 1\n\n", "a = 1\n", "a = 1"]) {
            scratch("tail")
            write(theirs)
            expect((await codexConnect()).code).toBe("written")
            expect((await codexDisconnect()).code).toBe("removed")
            expect(JSON.stringify(read())).toBe(JSON.stringify(theirs))
        }
    })
})

// A symlink needs Developer Mode on Windows, and a mode there is an ACL.
describeIf(!WIN, "Codex's config.toml: a dotfiles link and the file's mode (POSIX)", () => {
    afterEach(() => { magerie.mcp._setCodexRootsForTests() })

    test("a symlinked config.toml: its target is written, the link stays", async () => {
        scratch("symlink")
        const target = magerie.fs.join(root, "dotfiles-config.toml")
        write("a = 1\n", target)
        expect(magerie.fs._symlinkForTests(target, config)).toBe(true)
        expect((await codexConnect()).code).toBe("written")
        expect(read(target)).toBe(`a = 1\n\n${table()}`)
        expect(read()).toBe(read(target))
        expect((await codexDisconnect()).code).toBe("removed")
        expect(read(target)).toBe("a = 1\n")
    })

    test("the file's permissions are kept", async () => {
        scratch("mode")
        write("a = 1\n")
        expect(magerie.fs.chmod(config, 0o600).ok).toBe(true)
        expect((await codexConnect()).code).toBe("written")
        const st = magerie.fs.stat(config)
        expect(st.ok && (st.value.mode & 0o777)).toBe(0o600)
    })
}, { platformGated: WIN })
