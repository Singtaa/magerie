// Agent-access secrets on disk (docs/agent-access-research.md): M2, L5 and
// M3's token race.
//
//  - M2: the token and discovery files were written in place (`fopen "w"`:
//    truncate, follow symlinks, start at the umask mode) and chmod'ed after, and
//    ~/.magerie was 0755. A reader mid-write saw an empty token; there was a
//    window where the file was world-readable. Now every write is a temp file
//    at its final mode, fsync'd and renamed, and the directory is 0700.
//  - L5: any non-empty stored string was accepted as the token.
//  - M3: two first-ever launches could each mint a token; one then answered
//    401 to every client of the other. The first mint is now exclusive.
//
// Everything here runs in a scratch dir via _setAgentAccessDirForTests; the
// user's real ~/.magerie is never touched.

import { describe, test, expect, afterEach, wallSleep } from "./framework"
import { ensureToken } from "../src/mcp/transport"
import { _setAgentAccessDirForTests } from "../src/mcp/testing"
import { isWindowsPlatform } from "../src/utils"

const POSIX = !isWindowsPlatform()

function scratchDir(tag: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `magerie-secrets-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(dir, true)
    return dir
}

function modeOf(path: string): number {
    const st = magerie.fs.stat(path)
    return st.ok ? st.value.mode : -1
}

function read(path: string): string {
    const r = magerie.fs.readFile(path)
    return r.ok ? r.value : ""
}

describe("writeFileAtomic / ensurePrivateDir", () => {
    test("writes the content at 0600 by default, whatever the umask", () => {
        const path = magerie.fs.join(scratchDir("mode"), "secret")
        const r = magerie.fs.writeFileAtomic(path, "s3cret")
        expect(r.ok && r.value === "written").toBe(true)
        expect(read(path)).toBe("s3cret")
        if (POSIX) expect(modeOf(path)).toBe(0o600)
    })

    test("an explicit mode is honoured (a helper script is 0755)", () => {
        const path = magerie.fs.join(scratchDir("exec"), "helper.sh")
        magerie.fs.writeFileAtomic(path, "#!/bin/sh\n", { mode: 0o755 })
        if (POSIX) expect(modeOf(path)).toBe(0o755)
        expect(read(path)).toBe("#!/bin/sh\n")
    })

    test("exclusive never replaces an existing file; plain replaces it", () => {
        const path = magerie.fs.join(scratchDir("excl"), "token")
        const first = magerie.fs.writeFileAtomic(path, "one", { exclusive: true })
        expect(first.ok && first.value === "written").toBe(true)
        const second = magerie.fs.writeFileAtomic(path, "two", { exclusive: true })
        expect(second.ok && second.value === "exists").toBe(true)
        expect(read(path)).toBe("one")
        const plain = magerie.fs.writeFileAtomic(path, "three")
        expect(plain.ok && plain.value === "written").toBe(true)
        expect(read(path)).toBe("three")
    })

    test("no temp file is left behind", () => {
        const dir = scratchDir("clean")
        magerie.fs.writeFileAtomic(magerie.fs.join(dir, "a"), "x")
        magerie.fs.writeFileAtomic(magerie.fs.join(dir, "a"), "y", { exclusive: true })
        const listed = magerie.fs.readDir(dir)
        expect(listed.ok ? listed.value.map(e => e.name) : []).toEqual(["a"])
    })

    test("ensurePrivateDir creates at 0700 and tightens an existing 0755 dir", () => {
        const base = scratchDir("dir")
        const fresh = magerie.fs.join(base, "fresh")
        expect(magerie.fs.ensurePrivateDir(fresh).ok).toBe(true)
        expect(magerie.fs.stat(fresh).ok).toBe(true)
        if (POSIX) expect(modeOf(fresh)).toBe(0o700)

        const loose = magerie.fs.join(base, "loose")
        magerie.fs.mkdir(loose)
        if (POSIX) {
            magerie.fs.chmod(loose, 0o755)
            expect(modeOf(loose)).toBe(0o755)
        }
        expect(magerie.fs.ensurePrivateDir(loose).ok).toBe(true)
        if (POSIX) expect(modeOf(loose)).toBe(0o700)
    })
})

describe("MCP bearer token on disk", () => {
    afterEach(() => { _setAgentAccessDirForTests(null) })

    test("a first launch mints a 48-hex token, owner-only, in a 0700 dir", () => {
        const dir = magerie.fs.join(scratchDir("mint"), ".magerie")
        _setAgentAccessDirForTests(dir)
        const token = ensureToken()
        expect(/^[0-9a-f]{48}$/.test(token)).toBe(true)
        const tokenPath = magerie.fs.join(dir, "mcp-token")
        expect(read(tokenPath)).toBe(token)
        if (POSIX) {
            expect(modeOf(tokenPath)).toBe(0o600)
            expect(modeOf(dir)).toBe(0o700)
            expect(modeOf(magerie.fs.join(dir, "mcp-auth-helper.sh"))).toBe(0o755)
        }
    })

    test("the token persists across launches (R2)", () => {
        _setAgentAccessDirForTests(magerie.fs.join(scratchDir("keep"), ".magerie"))
        const first = ensureToken()
        expect(ensureToken()).toBe(first)
    })

    test("a stored token of the wrong shape is replaced (L5)", () => {
        const dir = magerie.fs.join(scratchDir("l5"), ".magerie")
        magerie.fs.mkdir(dir, true)
        magerie.fs.writeFile(magerie.fs.join(dir, "mcp-token"), "abc")
        _setAgentAccessDirForTests(dir)
        const token = ensureToken()
        expect(token === "abc").toBe(false)
        expect(/^[0-9a-f]{48}$/.test(token)).toBe(true)
        expect(read(magerie.fs.join(dir, "mcp-token"))).toBe(token)
    })

    test("a launch rewrites only what changed: the helper and README stay, a stale README is replaced", async () => {
        // Each atomic write is a write-through replace, 30-100 ms on Windows.
        const dir = magerie.fs.join(scratchDir("unchanged"), ".magerie")
        _setAgentAccessDirForTests(dir)
        ensureToken()
        const helper = magerie.fs.join(dir, magerie.platform === "windows" ? "mcp-auth-helper.cmd" : "mcp-auth-helper.sh")
        const readme = magerie.fs.join(dir, "README")
        const when = (path: string) => { const st = magerie.fs.stat(path); return st.ok ? st.value.modifiedAt : -1 }
        const helperAt = when(helper)
        const readmeText = read(readme)
        expect(helperAt > 0).toBe(true)
        await wallSleep(30)
        ensureToken()
        expect(when(helper)).toBe(helperAt)
        magerie.fs.writeFile(readme, "stale")
        ensureToken()
        expect(read(readme)).toBe(readmeText)
        if (POSIX) {
            magerie.fs.chmod(helper, 0o644)
            ensureToken()
            expect(modeOf(helper)).toBe(0o755)
        }
    })

    test("an older build's mcp.json token is adopted, so its client configs keep working", () => {
        const dir = magerie.fs.join(scratchDir("legacy"), ".magerie")
        magerie.fs.mkdir(dir, true)
        const legacy = "0123456789abcdef0123456789abcdef0123456789abcdef"
        magerie.fs.writeFile(magerie.fs.join(dir, "mcp.json"), JSON.stringify({ port: 7896, token: legacy }))
        _setAgentAccessDirForTests(dir)
        expect(ensureToken()).toBe(legacy)
        expect(read(magerie.fs.join(dir, "mcp-token"))).toBe(legacy)
    })

    test("a token another instance minted first wins (M3)", () => {
        // The race's loser: by the time it writes, the winner's file exists.
        // Exclusive creation makes the loser adopt it rather than overwrite.
        const dir = magerie.fs.join(scratchDir("race"), ".magerie")
        _setAgentAccessDirForTests(dir)
        magerie.fs.ensurePrivateDir(dir)
        const winner = "fedcba9876543210fedcba9876543210fedcba9876543210"
        const w = magerie.fs.writeFileAtomic(magerie.fs.join(dir, "mcp-token"), winner, { exclusive: true })
        expect(w.ok && w.value === "written").toBe(true)
        expect(ensureToken()).toBe(winner)
    })
})
