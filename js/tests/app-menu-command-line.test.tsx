// The `magerie` command on PATH: a fresh agent outside the
// app runs `which magerie`, and magerie.commandLine puts the bundle's
// bin/magerie there. Install links into ~/.local/bin, and says so when the
// login shell's PATH lacks it (round 5: no admin prompt, no system folder).
// It never replaces a magerie that Magerie cannot prove it linked, and Remove
// takes only those.
//
// No menu item of its own: Connect Claude Code / Codex links it when none is
// there (app-menu-agent-connect.test.tsx). Under
// --test with no roots set, the binding works in the process's own scratch
// profile, never the person's PATH folders.

import { describeIf, test, expect, afterEach } from "./framework"
import type { CommandLineOutcome } from "../src/magerie"

const MAC = typeof magerie !== "undefined" && magerie.platform === "macos"

let scratchSeq = 0

function scratch(): { root: string; home: string; local: string; elsewhere: string; earlier: string } {
    const root = magerie.fs.join(magerie.fs.tempDir, `cli-install-${Date.now()}-${scratchSeq++}`)
    const home = magerie.fs.join(root, "home")
    const local = magerie.fs.join(home, ".local", "bin")
    const elsewhere = magerie.fs.join(root, "elsewhere")
    const earlier = magerie.fs.join(root, "earlier")
    for (const d of [home, elsewhere, earlier]) magerie.fs.mkdir(d, true)
    return { root, home, local, elsewhere, earlier }
}

function bundleMagerie(): string {
    return magerie.fs.join(magerie.fs.bundleResourceDir, "bin", "magerie")
}

/** One install or remove; the job runs on a worker and answers on the main thread. */
function run(action: "install" | "remove"): Promise<CommandLineOutcome> {
    return new Promise((resolve, reject) => {
        const cli = magerie.commandLine!
        const started = action === "install" ? cli.install(resolve) : cli.remove(resolve)
        if (!started) reject(new Error(`${action} did not start`))
    })
}

describeIf(MAC, "magerie.commandLine: install, remove, what is there", () => {
    const roots: string[] = []
    afterEach(() => {
        magerie.commandLine?._rootsForTests?.(null)
        for (const r of roots.splice(0)) magerie.fs.deleteRecursive(r)
    })

    function use(dirs: ReturnType<typeof scratch>, loginPath: string): void {
        roots.push(dirs.root)
        expect(magerie.commandLine?._rootsForTests?.({ home: dirs.home, loginPath })).toBe(true)
    }

    test("~/.local/bin on the login PATH: linked there; again replaces it in place; Remove takes it away", async () => {
        expect(magerie.fs.stat(bundleMagerie()).ok).toBe(true)
        const dirs = scratch()
        use(dirs, `/usr/bin:${dirs.local}:/bin`)
        const link = magerie.fs.join(dirs.local, "magerie")
        expect(magerie.commandLine!.installedAt()).toBe("")

        expect(await run("install")).toEqual({ ok: true, notOnPath: false, removed: [], path: link })
        expect(magerie.fs.readLink(link)).toBe(bundleMagerie())
        expect(magerie.commandLine!.installedAt()).toBe(link)

        expect((await run("install")).path).toBe(link)
        expect(magerie.fs.readLink(link)).toBe(bundleMagerie())

        expect(await run("remove")).toEqual({ ok: true, notOnPath: false, removed: [link] })
        expect(magerie.fs.stat(link).ok).toBe(false)
        expect(magerie.commandLine!.installedAt()).toBe("")
        expect((await run("remove")).removed).toEqual([])
    })

    test("an earlier magerie on PATH: linked in ~/.local/bin all the same, the earlier one named", async () => {
        const dirs = scratch()
        const old = magerie.fs.join(dirs.earlier, "magerie")
        magerie.fs.writeFile(old, "#!/bin/sh\necho old\n")
        magerie.fs.chmod(old, 0o755)
        use(dirs, `${dirs.earlier}:/usr/bin:${dirs.local}:/bin`)
        const link = magerie.fs.join(dirs.local, "magerie")

        const o = await run("install")
        expect(o.path).toBe(link)
        expect(o.shadow).toBe(old)
        expect(o.notOnPath).toBe(false)
        expect(magerie.fs.readLink(link)).toBe(bundleMagerie())
        expect(magerie.commandLine!.installedAt()).toBe(link)

        expect((await run("remove")).removed).toEqual([link])
        expect(magerie.fs.readFile(old).ok).toBe(true)
    })

    test("a magerie there that is not Magerie's (a shim, another tool): counted as there, never replaced or removed", async () => {
        const dirs = scratch()
        magerie.fs.mkdir(dirs.local, true)
        const shim = magerie.fs.join(dirs.local, "magerie")
        magerie.fs.writeFile(shim, "#!/bin/sh\necho shim\n")
        magerie.fs.chmod(shim, 0o755)
        const other = magerie.fs.join(dirs.elsewhere, "magerie")
        expect(magerie.fs._symlinkForTests("/bin/echo", other)).toBe(true)
        use(dirs, `${dirs.local}:/usr/bin:${dirs.elsewhere}`)

        // What a Connect asks first: a command is there, so it links nothing.
        expect(magerie.commandLine!.installedAt()).toBe(shim)
        const o = await run("install")
        expect(o.ok).toBe(false)
        expect(o.blocker).toBe(shim)
        expect(magerie.fs.readFile(shim)).toEqual({ ok: true, value: "#!/bin/sh\necho shim\n" })

        expect((await run("remove")).removed).toEqual([])
        expect(magerie.fs.readFile(shim).ok).toBe(true)
        expect(magerie.fs.readLink(other)).toBe("/bin/echo")
    })

    test("no roots set: the test process's own scratch profile, never the person's ~/.local/bin", async () => {
        magerie.commandLine?._rootsForTests?.(null)
        const before = magerie.commandLine!.installedAt()
        expect(before === "" || before.startsWith(magerie.fs.tempDir)).toBe(true)
        const o = await run("install")
        expect(o.ok).toBe(true)
        expect(o.path!.startsWith(magerie.fs.tempDir)).toBe(true)
        expect(magerie.commandLine!.installedAt()).toBe(o.path!)
        expect((await run("remove")).removed).toEqual([o.path!])
    })
}, { platformGated: !MAC })
