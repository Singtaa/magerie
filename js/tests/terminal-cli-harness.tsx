// Shared harness for the `magerie` CLI suites: a real Terminal node shell,
// typed into like a user would, and the repo's launcher scripts staged in a
// temp dir (the bundle's Resources/bin copy only refreshes when the app
// relinks, so it can lag the source).

import React from "react"
import { mountTestHarness, pressKey, repoPath } from "./framework"
import { View } from "../src/magerie-react"
import { hasPrompt } from "./terminal-shell"
import { isWindowsPlatform } from "../src/utils"

export const WINDOWS = isWindowsPlatform()
export const AVAILABLE = typeof magerie.terminal !== "undefined" && magerie.terminal.isAvailable()

export interface McpSurface {
    startServer(port: number, handler: (req: { path: string; body?: string; authorization?: string }) =>
        { status: number; contentType: string; body: string }): boolean
    stopServer(): void
    getPid(): number
    _setRuntimeDirForTests(dir: string): void
    _noteFocusedAtForTests(ms: number): void
    /** This process's pid, the one its runtime file names. */
    getPid(): number
}
export const mcpOf = (): McpSurface | undefined => (magerie as unknown as { mcp?: McpSurface }).mcp

export async function waitReal(label: string, cond: () => boolean, timeoutMs: number) {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
        if (cond()) return
        await new Promise<void>((r) => setTimeout(() => r(), 30))
    }
    throw new Error(`terminal cli: timed out waiting for ${label} after ${timeoutMs}ms`)
}

/** The agent dir of a scratch home, as the CLI side reads it (run/, the token,
 *  ssh/). A test shell inherits this run's own MAGERIE_AGENT_DIR (the native
 *  TestEnvironment.h, #1424), which wins over HOME / USERPROFILE, so a command
 *  that points the CLI at a scratch home names its agent dir too. */
export const agentDirOf = (home: string) => magerie.fs.join(home, ".magerie")

export const screen = (id: string) => magerie.terminal.debugGetScreenText(id) ?? ""

export async function openShell(id: string) {
    mountTestHarness(
        <View testID="term-root" style={{ flex: 1, backgroundColor: "#000000" }}>
            <magerie-terminal testID="term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
        </View>
    )
    await waitReal("shell prompt", () => hasPrompt(screen(id)), 10000)
    magerie.setFocusByTestId("term")
}

export async function run(id: string, command: string, expectOut: RegExp, label: string) {
    for (const ch of command) pressKey(ch, ch)
    pressKey("Enter", "Enter")
    await waitReal(label, () => expectOut.test(screen(id)), 15000)
}

let routeCache: string | null = null

/** The built magerie-route beside this app's binary, found through the bin dir
 *  its runtime file names (no binding gives the executable's own path). */
export function routePath(): string {
    if (routeCache) return routeCache
    const mcp = mcpOf()!
    const probe = magerie.fs.join(magerie.fs.tempDir, `magerie-route-probe-${Date.now()}`)
    mcp._setRuntimeDirForTests(probe)
    let bin = ""
    try {
        const listed = magerie.fs.readDir(probe)
        const file = listed.ok ? listed.value.find(e => /^\d+\.info$/.test(e.name)) : undefined
        const read = file ? magerie.fs.readFile(file.path) : undefined
        bin = (read?.ok ? read.value : "").split("\n").find(l => l.startsWith("bin="))?.slice(4) ?? ""
    } finally {
        mcp._setRuntimeDirForTests("")
    }
    if (!bin) throw new Error("terminal cli: the runtime file named no bin dir, so magerie-route cannot be found")
    // <bundle>/Contents/Resources/bin -> <bundle>/Contents/MacOS; Windows:
    // <app>/Resources/bin -> <app>, beside Magerie.exe.
    const up = magerie.fs.join(magerie.fs.join(bin, ".."), "..")
    routeCache = WINDOWS ? magerie.fs.join(up, "magerie-route.exe") : magerie.fs.join(magerie.fs.join(up, "MacOS"), "magerie-route")
    if (!magerie.fs.exists(routeCache)) throw new Error(`terminal cli: no magerie-route at ${routeCache}`)
    return routeCache
}

/** Copy the repo's launcher scripts into a fresh temp dir shaped like a bundle
 *  (<dir>/Contents/Resources/bin, the router at <dir>/Contents/MacOS, as a shim
 *  onto the built one), so the script finds the router as it does in the app.
 *  Returns the bin dir. */
export function stageScripts(names: string[]): string {
    const root = magerie.fs.join(magerie.fs.tempDir, `magerie-h3-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    const contents = magerie.fs.join(root, "Contents")
    const dir = magerie.fs.join(magerie.fs.join(contents, "Resources"), "bin")
    magerie.fs.mkdir(dir, true)
    if (!WINDOWS) {
        const macos = magerie.fs.join(contents, "MacOS")
        magerie.fs.mkdir(macos, true)
        writeExec(magerie.fs.join(macos, "magerie-route"), `#!/bin/sh\nexec '${routePath()}' "$@"\n`)
    } else {
        // magerie-launcher.ps1 looks two folders above its own: <app>\magerie-route.exe.
        const copied = magerie.fs.copy(routePath(), magerie.fs.join(contents, "magerie-route.exe"))
        if (!copied.ok) throw new Error(`terminal cli: cannot copy magerie-route.exe: ${copied.error.message}`)
    }
    for (const n of names) {
        const read = magerie.fs.readFile(repoPath(`assets/terminal/bin/${n}`))
        if (!read.ok) throw new Error(`terminal cli: cannot read assets/terminal/bin/${n}`)
        const dest = magerie.fs.join(dir, n)
        // A name with a folder ("agents/claude") stages into that folder.
        if (n.includes("/")) magerie.fs.mkdir(magerie.fs.join(dir, n.slice(0, n.lastIndexOf("/"))), true)
        magerie.fs.writeFile(dest, read.value)
        magerie.fs.chmod(dest, 0o755)
    }
    return dir
}

export function writeExec(path: string, body: string) {
    magerie.fs.writeFile(path, body)
    magerie.fs.chmod(path, 0o755)
}

