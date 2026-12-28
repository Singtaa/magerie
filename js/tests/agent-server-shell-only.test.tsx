// A0 (docs/agent-review.md; agent plan item 16, option (i)). With the Agent
// Server switch off, any open Terminal node kept the server up (useMCPServer:
// `agentServerEnabled || demanded`): the runtime file said server=on, `GET /`
// answered with the pointer, and an agent OUTSIDE Magerie found it and drove
// the board with the shared ~/.magerie/mcp-token.
//
// Now a server owed only to Terminal-node demand is SHELL-ONLY: it takes
// nothing but the per-launch credential native puts in its own shells'
// environment (MAGERIE_MCP_SHELL_TOKEN), answers everyone else with a bare 404,
// and the runtime file says server=off (plus shells=on, no url). Flipping the
// switch changes the mode in place, so open shells keep their port.
//
// Three layers: the transport gate (pure), the native runtime file and
// credential, and the whole thing end to end in a real Terminal-node shell
// with the repo's CLI and helper.

import React, { useState } from "react"
import { describe, describeIf, test, expect, afterEach, mountTestHarness, flushAll, expectElement } from "./framework"
import { TEST_PORTS, TEST_PORT_FALLBACK } from "./ports"
import { createMCPServer, createTransportHandler, isMCPTransportRunning, getMCPTransportPort, startMCPTransport, stopMCPTransport, setMCPTransportPublic } from "../src/mcp"
import type { MCPContext, TransportRequest, TransportResponse } from "../src/mcp"
import { _setAgentAccessDirForTests } from "../src/mcp/testing"
import { useMCPServer } from "../src/app"
import { boardControl } from "../src/board-control"
import { View } from "../src/components"
import { WINDOWS, AVAILABLE, screen, openShell, run, stageScripts, waitReal, agentDirOf } from "./terminal-cli-harness"

// Own port block (ports.ts). The tests read
// the port they actually bound rather than assume PORT: another process (a
// parallel shard's fallback, another checkout's run) holding it is legal, and
// the transport falls forward exactly as the app does. What a test pins is
// "the same port throughout", never "this number".
const PORT = TEST_PORTS.shellOnly
const FALLBACK = TEST_PORT_FALLBACK
/** Where the port setting moves in the #715 test (its own walker block). */
const MOVED = TEST_PORTS.shellOnlyPort

/** A raw native bind, falling forward like startMCPTransport. 0 if none. */
function bindNative(handler: () => TransportResponse): number {
    for (let p = PORT; p < PORT + FALLBACK; p++) {
        if (magerie.mcp.startServer(p, handler)) return p
    }
    return 0
}

const inRange = (port: number) => port >= PORT && port < PORT + FALLBACK
const SHARED = "a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0"
const SHELL = "5e115e115e115e115e115e115e115e115e115e115e115e11"

function mockContext(): MCPContext {
    return {
        listWindows: () => [{ id: "main", documentName: "Doc", filePath: null, isDirty: false, isActive: true,
            viewport: { x: 0, y: 0, scale: 1, width: 100, height: 100 }, userGraphPath: [],
            graphUri: "magerie://window/main/graph", pipelineUri: "magerie://window/main/pipeline" }],
        getActiveWindowId: () => "main",
        getGraph: () => ({ nodes: [], connections: [], viewport: { x: 0, y: 0, scale: 1, width: 100, height: 100 } }),
        getUserGraphPath: () => [],
        on: () => () => {},
    } as unknown as MCPContext
}

function req(path: string, over: Partial<TransportRequest> = {}): TransportRequest {
    return {
        requestId: 1, method: path === "/cli" ? "POST" : "GET", path, body: path === "/cli" ? JSON.stringify({ op: "tools" }) : "",
        contentType: "application/json", origin: "", host: "127.0.0.1", accept: "*/*",
        mcpSessionId: "", mcpProtocolVersion: "", authorization: "",
        ...over,
    }
}

/** The real handler with a switchable mode; /cli defers, so `h` resolves the
 *  completed response either way. */
function makeHandler(mode: { isPublic: boolean }) {
    const server = createMCPServer(mockContext())
    const pending = new Map<number, (r: TransportResponse) => void>()
    const handler = createTransportHandler(server, {
        token: SHARED,
        isPublic: () => mode.isPublic,
        isShellAuthorization: (header) => header === `Bearer ${SHELL}`,
        completeRequest: (id, r) => { pending.get(id)?.(r); pending.delete(id) },
    })
    let nextId = 1
    return (r: TransportRequest): Promise<TransportResponse> => {
        const id = nextId++
        return new Promise<TransportResponse>((resolve) => {
            pending.set(id, resolve)
            const direct = handler({ ...r, requestId: id })
            if (!direct.deferred) { pending.delete(id); resolve(direct) }
        })
    }
}

const shared = { authorization: `Bearer ${SHARED}` }
const fromShell = { authorization: `Bearer ${SHELL}` }

describe("A0: the transport gate, public vs shell-only", () => {
    test("shell-only: the shared token, no token and the public paths all get a bare 404", async () => {
        const mode = { isPublic: true }
        const h = makeHandler(mode)
        // Liveness: public, the same requests are answered.
        expect((await h(req("/cli", shared))).status).toBe(200)
        const pointer = await h(req("/"))
        expect(pointer.status).toBe(200)
        expect(pointer.body.includes("magerie")).toBe(true)
        expect((await h(req("/.well-known/mcp/server-card.json"))).status).toBe(200)

        mode.isPublic = false
        for (const r of [req("/cli", shared), req("/cli"), req("/"), req("/.well-known/mcp/server-card.json"), req("/mcp", shared)]) {
            const res = await h(r)
            expect(res.status).toBe(404)
            // Nothing that names the app, the command, or a credential.
            expect(res.body).toBe(JSON.stringify({ error: "Not found" }))
            expect(res.headers ?? []).toEqual([])
        }
    })

    test("shell-only: the shell credential is served, on the same handler", async () => {
        const mode = { isPublic: false }
        const h = makeHandler(mode)
        expect((await h(req("/cli", shared))).status).toBe(404)
        const res = await h(req("/cli", fromShell))
        expect(res.status).toBe(200)
        expect(res.body.includes("graph_action")).toBe(true)
    })

    test("public: the shared token and the shell credential both work; anything else is 401", async () => {
        const h = makeHandler({ isPublic: true })
        expect((await h(req("/cli", shared))).status).toBe(200)
        expect((await h(req("/cli", fromShell))).status).toBe(200)
        expect((await h(req("/cli"))).status).toBe(401)
        expect((await h(req("/cli", { authorization: "Bearer nope" }))).status).toBe(401)
    })
})

// Native: the runtime file and the credential

function scratchHome(tag: string): string {
    const home = magerie.fs.join(magerie.fs.tempDir, `magerie-a0-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    magerie.fs.mkdir(magerie.fs.join(home, ".magerie"), true)
    magerie.fs.writeFile(magerie.fs.join(magerie.fs.join(home, ".magerie"), "mcp-token"), SHARED)
    return home
}

/** This process's runtime file, parsed. */
function ownEntry(runDir: string): Record<string, string> {
    const listed = magerie.fs.readDir(runDir)
    const file = listed.ok ? listed.value.find(e => /^\d+\.info$/.test(e.name)) : undefined
    const out: Record<string, string> = {}
    if (!file) return out
    const read = magerie.fs.readFile(file.path)
    for (const line of (read.ok ? read.value : "").split("\n")) {
        const eq = line.indexOf("=")
        if (eq > 0) out[line.slice(0, eq)] = line.slice(eq + 1)
    }
    return out
}

describe("A0: the runtime file says off while the server serves shells only", () => {
    test("not advertised: server=off, shells=on, no port or url; advertised again: on, same port", () => {
        const runDir = magerie.fs.join(magerie.fs.join(scratchHome("file"), ".magerie"), "run")
        magerie.mcp._setRuntimeDirForTests(runDir)
        try {
            const port = bindNative(() => ({ status: 200, contentType: "text/plain", body: "" }))
            expect(port > 0).toBe(true)
            expect(ownEntry(runDir).server).toBe("on")

            magerie.mcp.setAdvertised(false)
            const hidden = ownEntry(runDir)
            expect(hidden.server).toBe("off")
            expect(hidden.shells).toBe("on")
            expect("port" in hidden).toBe(false)
            expect("url" in hidden).toBe(false)
            expect(magerie.mcp.isRunning()).toBe(true)

            magerie.mcp.setAdvertised(true)
            const shown = ownEntry(runDir)
            expect(shown.server).toBe("on")
            expect(shown.url).toBe(`http://127.0.0.1:${port}/mcp`)
            expect("shells" in shown).toBe(false)

            // Stopped: plain off, whatever the flag says.
            magerie.mcp.setAdvertised(false)
            magerie.mcp.stopServer()
            const stopped = ownEntry(runDir)
            expect(stopped.server).toBe("off")
            expect("shells" in stopped).toBe(false)
        } finally {
            magerie.mcp.stopServer()
            magerie.mcp.setAdvertised(true)
            magerie.mcp._setRuntimeDirForTests("")
        }
    })

    test("the shell credential check refuses anything that is not the credential", () => {
        expect(magerie.mcp.isShellAuthorization("")).toBe(false)
        expect(magerie.mcp.isShellAuthorization(`Bearer ${SHARED}`)).toBe(false)
        expect(magerie.mcp.isShellAuthorization("Bearer ")).toBe(false)
    })
})

// The hook: the switch flips the mode in place

let setAgentForTest: ((on: boolean) => void) | null = null
let setPortForTest: ((port: number) => void) | null = null

function Harness({ demand }: { demand: boolean }) {
    const [agent, setAgent] = useState(false)
    const [port, setPort] = useState<number>(PORT)
    setAgentForTest = setAgent
    setPortForTest = setPort
    const ref = <T,>(v: T) => ({ current: v })
    useMCPServer({
        graphRef: ref({ nodes: [], connections: [] }),
        subgraphPathRef: ref([]),
        reconstructRootGraph: () => ({ nodes: [], connections: [] }),
        documentNameRef: ref("test"),
        filePathRef: ref(null),
        isDirtyRef: ref(false),
        dispatchGraphActionRef: ref(null),
        graphBridgeRef: ref(null),
        pipelineEngine: { getState: () => ({ status: "idle", nodeStates: new Map() }), on: () => () => {} } as never,
        getNodeOutput: () => null,
        execute: () => {},
        graphUndoRef: ref(null),
        graphRedoRef: ref(null),
        graphUndoStateRef: ref(null),
        playbackStore: {} as never,
        isPlayingRef: ref(false),
        playRef: ref(() => {}),
        pauseRef: ref(() => {}),
        seekTime: async () => {},
        agentServerEnabled: agent,
        registerWithClaudeCode: false,
        mcpServerPort: port,
        boardControlDemand: demand,
    })
    return <View testID="a0-harness" style={{ width: 40, height: 40 }} />
}

describe("A0: the switch, with a Terminal node holding demand", () => {
    afterEach(() => {
        // Unmount the hook first: left mounted, its cleanup would stop
        // whatever server the NEXT test starts, at that test's first mount.
        mountTestHarness(<View />)
        stopMCPTransport()
        setMCPTransportPublic(true)
        _setAgentAccessDirForTests(null)
        magerie.mcp._setRuntimeDirForTests("")
        setAgentForTest = null
        setPortForTest = null
    })

    test("off: the server runs shell-only; on: advertised on the same port, no restart", () => {
        const home = scratchHome("hook")
        const runDir = magerie.fs.join(magerie.fs.join(home, ".magerie"), "run")
        _setAgentAccessDirForTests(magerie.fs.join(home, ".magerie"))
        magerie.mcp._setRuntimeDirForTests(runDir)
        mountTestHarness(<Harness demand={true} />)
        flushAll()
        expectElement("a0-harness").toBeVisible()
        expect(isMCPTransportRunning()).toBe(true)
        const port = getMCPTransportPort()
        expect(inRange(port)).toBe(true)
        const off = ownEntry(runDir)
        expect(off.server).toBe("off")
        expect(off.shells).toBe("on")

        // Every endpoint the hook publishes from here on: a restart would
        // publish 0 (stopped) before the port again.
        const published: number[] = []
        let last = boardControl.getState().port
        const unsubscribe = boardControl.subscribe(() => {
            const port = boardControl.getState().port
            if (port !== last) { published.push(port); last = port }
        })
        try {
            setAgentForTest!(true)
            flushAll()
            const on = ownEntry(runDir)
            expect(on.server).toBe("on")
            expect(on.url).toBe(`http://127.0.0.1:${port}/mcp`)
            expect(getMCPTransportPort()).toBe(port)

            setAgentForTest!(false)
            flushAll()
            expect(isMCPTransportRunning()).toBe(true)
            expect(ownEntry(runDir).server).toBe("off")
            expect(published).toEqual([])
        } finally { unsubscribe() }
    })

    test("a port change while shell-only waits for the switch, so open shells keep their port (#715)", () => {
        // Shell-only, the runtime file names no port (A0), so a shell spawned
        // on the old port cannot find a moved server: its CLI falls back to
        // the dead spawn-time MAGERIE_MCP_URL. With the switch on, the file
        // names the live url and the CLI reads it (#694), so that is when the
        // new port applies.
        const home = scratchHome("port")
        const runDir = magerie.fs.join(magerie.fs.join(home, ".magerie"), "run")
        _setAgentAccessDirForTests(magerie.fs.join(home, ".magerie"))
        magerie.mcp._setRuntimeDirForTests(runDir)
        mountTestHarness(<Harness demand={true} />)
        flushAll()
        expectElement("a0-harness").toBeVisible()
        expect(isMCPTransportRunning()).toBe(true)
        const port = getMCPTransportPort()
        expect(inRange(port)).toBe(true)
        expect(ownEntry(runDir).server).toBe("off")

        const published: number[] = []
        let last = boardControl.getState().port
        const unsubscribe = boardControl.subscribe(() => {
            const now = boardControl.getState().port
            if (now !== last) { published.push(now); last = now }
        })
        try {
            setPortForTest!(MOVED)
            flushAll()
            expect(isMCPTransportRunning()).toBe(true)
            expect(getMCPTransportPort()).toBe(port)
            expect(published).toEqual([])

            // Liveness: the setting did land; the switch going on applies it.
            setAgentForTest!(true)
            flushAll()
            const moved = getMCPTransportPort()
            expect(moved >= MOVED && moved < MOVED + FALLBACK).toBe(true)
            const on = ownEntry(runDir)
            expect(on.server).toBe("on")
            expect(on.url).toBe(`http://127.0.0.1:${moved}/mcp`)
        } finally { unsubscribe() }
    })
})

// #1525: reopened right after a crash, the dead Magerie still holds the port.

describe("A Magerie on its way out holds the port (#1525)", () => {
    let held = -1
    afterEach(() => {
        mountTestHarness(<View />)
        stopMCPTransport()
        magerie.mcp._setOtherInstanceForTests(0, 0)
        if (held !== -1) magerie.mcp._releasePortForTests(held)
        held = -1
        setMCPTransportPublic(true)
        _setAgentAccessDirForTests(null)
        magerie.mcp._setRuntimeDirForTests("")
        setAgentForTest = null
        setPortForTest = null
    })

    /** The server up beside a Magerie on `MOVED`. */
    function startBeside(): number {
        const dir = magerie.fs.join(scratchHome("held"), ".magerie")
        _setAgentAccessDirForTests(dir)
        magerie.mcp._setRuntimeDirForTests(magerie.fs.join(dir, "run"))
        held = magerie.mcp._holdPortForTests(MOVED)
        expect(held).not.toBe(-1)
        magerie.mcp._setOtherInstanceForTests(MOVED, 4242)
        mountTestHarness(<Harness demand={false} />)
        setPortForTest!(MOVED)
        setAgentForTest!(true)
        flushAll()
        magerie.mcp._takeFailedBindsForTests?.()
        const beside = getMCPTransportPort()
        expect(beside > MOVED && beside < MOVED + FALLBACK).toBe(true)
        magerie.advanceTime(5000)
        flushAll()
        expect(getMCPTransportPort()).toBe(beside)
        return beside
    }
    function letGo(): void {
        magerie.mcp._releasePortForTests(held)
        held = -1
        magerie.mcp._setOtherInstanceForTests(0, 0)
    }

    test("once it's gone, the server moves to the port the setting names", () => {
        startBeside()
        letGo()
        magerie.advanceTime(1100)
        flushAll()
        expect(getMCPTransportPort()).toBe(MOVED)
        expect(boardControl.getState().port).toBe(MOVED)
    })

    test("a server a client has reached stays where it is", async () => {
        const beside = startBeside()
        let status = 0
        magerie.http.request({ url: `http://127.0.0.1:${beside}/`, timeoutSeconds: 5 }, r => { status = r.status })
        await waitReal("the server's answer", () => status !== 0, 5000)
        expect(status).toBe(200)
        letGo()
        magerie.advanceTime(5000)
        flushAll()
        expect(getMCPTransportPort()).toBe(beside)
    })

    test("a Magerie that stays keeps its port, and the wait ends after a minute", () => {
        const beside = startBeside()
        // One step is one tick of the timer, however long.
        for (let i = 0; i < 61; i++) magerie.advanceTime(1000)
        flushAll()
        letGo()
        magerie.advanceTime(5000)
        flushAll()
        expect(getMCPTransportPort()).toBe(beside)
    })
})

// End to end: a real Terminal-node shell, the repo's CLI and helper

describeIf(AVAILABLE, "A0 end to end: switch off, a Terminal node open", () => {
    test("its own shell drives the board; a shell outside Magerie cannot, until the switch is on", { timeout: 120000 }, async () => {
        const home = scratchHome("e2e")
        const runDir = magerie.fs.join(magerie.fs.join(home, ".magerie"), "run")
        const dir = stageScripts(WINDOWS
            ? ["magerie.cmd", "magerie-launcher.ps1", "magerie-mcp-auth.cmd"]
            : ["magerie", "magerie-mcp-auth"])
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        const helper = magerie.fs.join(dir, WINDOWS ? "magerie-mcp-auth.cmd" : "magerie-mcp-auth")
        const body = magerie.fs.join(dir, "tools.json")
        magerie.fs.writeFile(body, JSON.stringify({ op: "tools" }))
        _setAgentAccessDirForTests(magerie.fs.join(home, ".magerie"))
        magerie.mcp._setRuntimeDirForTests(runDir)
        setMCPTransportPublic(false)
        expect(startMCPTransport({ port: PORT, context: mockContext() })).toBe(true)
        const port = getMCPTransportPort()
        expect(inRange(port)).toBe(true)
        const base = `http://127.0.0.1:${port}`
        // Spawned while the server runs: this is the shell a Terminal node gets.
        const id = magerie.terminal.createSession(220, 40)
        try {
            await openShell(id)
            expect(ownEntry(runDir).server).toBe("off")

            // The shell carries the credential, and native recognises it.
            await run(id, WINDOWS ? 'echo "a0tok=$env:MAGERIE_MCP_SHELL_TOKEN"' : 'echo "a0tok=$MAGERIE_MCP_SHELL_TOKEN"',
                /(^|\n)a0tok=[0-9a-f]{48}/m, "shell token echo")
            const tok = (/(^|\n)a0tok=([0-9a-f]{48})/m.exec(screen(id)) ?? [])[2] ?? ""
            expect(magerie.mcp.isShellAuthorization(`Bearer ${tok}`)).toBe(true)

            // 1. Inside: the shell's own CLI reaches the board (spawn-time URL,
            //    helper sends the shell credential).
            await run(id, WINDOWS
                ? `$env:USERPROFILE='${home}'; $env:MAGERIE_AGENT_DIR='${agentDirOf(home)}'; $env:MAGERIE_MCP_HELPER='${helper}'; & '${cli}' tools; echo "a0in=$LASTEXITCODE"`
                : `HOME=${home} MAGERIE_AGENT_DIR=${agentDirOf(home)} MAGERIE_MCP_HELPER=${helper} ${cli} tools; echo a0in=$?`,
            /(^|\n)a0in=\d+/m, "magerie tools inside")
            // Exit 0 only on HTTP 200: the server took the shell's credential.
            // (The tool list itself scrolls off a 40-row screen.)
            expect(/(^|\n)a0in=0( |$)/m.test(screen(id))).toBe(true)

            // 2. Outside (no Terminal-node variables): the switch is off, exit 3.
            const outside = WINDOWS
                ? `Remove-Item Env:MAGERIE_MCP_URL,Env:MAGERIE_MCP_HELPER,Env:MAGERIE_MCP_PID,Env:MAGERIE_MCP_SHELL_TOKEN -ErrorAction SilentlyContinue; $env:USERPROFILE='${home}'; $env:MAGERIE_AGENT_DIR='${agentDirOf(home)}'; `
                : `env -u MAGERIE_MCP_URL -u MAGERIE_MCP_HELPER -u MAGERIE_MCP_PID -u MAGERIE_MCP_SHELL_TOKEN HOME=${home} MAGERIE_AGENT_DIR=${agentDirOf(home)} `
            await run(id, WINDOWS ? `${outside}& '${cli}' tools; echo "a0out=$LASTEXITCODE"` : `${outside}${cli} tools; echo a0out=$?`,
                /(^|\n)a0out=\d+/m, "magerie tools outside, switch off")
            expect(/(^|\n)a0out=3( |$)/m.test(screen(id))).toBe(true)
            expect(screen(id).includes("Agent Server is off")).toBe(true)

            // 3. Outside, straight at the port with the SHARED token, and the
            //    pointer: both a bare 404.
            const curl = WINDOWS ? "curl.exe" : "curl"
            const nul = WINDOWS ? "NUL" : "/dev/null"
            await run(id, `${curl} -s --noproxy "*" -o ${nul} -w "a0raw=%{http_code}" -X POST -H "Authorization: Bearer ${SHARED}" --data-binary "@${body}" ${base}/cli; echo ""`,
                /(^|\n)a0raw=\d{3}/m, "shared token straight at the port")
            expect(/(^|\n)a0raw=404/m.test(screen(id))).toBe(true)
            await run(id, `${curl} -s --noproxy "*" -w "a0root=%{http_code}" ${base}/; echo ""`,
                /a0root=\d{3}/m, "GET / while shell-only")
            expect(/a0root=404/m.test(screen(id))).toBe(true)
            expect(screen(id).includes("magerie command")).toBe(false)

            // 4. The switch goes on: same server, same port, now advertised.
            setMCPTransportPublic(true)
            expect(getMCPTransportPort()).toBe(port)
            expect(ownEntry(runDir).server).toBe("on")
            await run(id, WINDOWS ? `${outside}& '${cli}' tools; echo "a0pub=$LASTEXITCODE"` : `${outside}${cli} tools; echo a0pub=$?`,
                /(^|\n)a0pub=\d+/m, "magerie tools outside, switch on")
            expect(/(^|\n)a0pub=0( |$)/m.test(screen(id))).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
            stopMCPTransport()
            setMCPTransportPublic(true)
            _setAgentAccessDirForTests(null)
            magerie.mcp._setRuntimeDirForTests("")
        }
    })
})

// #714: an MCP client that opened its SSE stream (GET /mcp) while the server
// was public kept receiving notifications after the switch went off, because
// nothing closed the stream. Going shell-only now closes every open stream; a
// Terminal-node shell's own client reconnects with its credential.
describeIf(AVAILABLE, "A0: streams opened while public close when the switch goes off (#714)", () => {
    test("an outside SSE stream gets nothing after the switch goes off", { timeout: 90000 }, async () => {
        const home = scratchHome("sse")
        const out = magerie.fs.join(home, "sse-out.txt")
        _setAgentAccessDirForTests(magerie.fs.join(home, ".magerie"))
        setMCPTransportPublic(true)
        expect(startMCPTransport({ port: PORT, context: mockContext() })).toBe(true)
        const port = getMCPTransportPort()
        expect(inRange(port)).toBe(true)
        const base = `http://127.0.0.1:${port}`
        const id = magerie.terminal.createSession(220, 24)
        const streamText = () => { const r = magerie.fs.readFile(out); return r.ok ? r.value : "" }
        try {
            await openShell(id)
            // An outside client with the SHARED token opens the stream. On
            // Windows curl writes the file itself (-o, opened share-read):
            // a -RedirectStandardOutput file may not be readable while curl
            // still holds it open.
            await run(id, WINDOWS
                ? `$null = Start-Process -NoNewWindow -FilePath curl.exe -ArgumentList '-s','-N','-o','${out}','--noproxy','*','-H','"Accept: text/event-stream"','-H','"Authorization: Bearer ${SHARED}"','${base}/mcp'; echo "sse=started"`
                : `curl -s -N --noproxy '*' -H 'Accept: text/event-stream' -H 'Authorization: Bearer ${SHARED}' ${base}/mcp > ${out} 2>/dev/null & echo sse=started`,
            /(^|\n)sse=started/m, "background SSE client")
            await waitReal("SSE stream open", () => magerie.mcp.getSSEConnectionCount() === 1, 10000)
            // Liveness: the stream really delivers while public.
            magerie.mcp.pushSSEEvent(JSON.stringify({ probe: "before" }))
            await waitReal("event delivered", () => streamText().includes("before"), 10000)

            setMCPTransportPublic(false)
            expect(magerie.mcp.getSSEConnectionCount()).toBe(0)
            expect(magerie.mcp.pushSSEEvent(JSON.stringify({ probe: "after" }))).toBe(0)
            await new Promise<void>((r) => setTimeout(() => r(), 300))
            expect(streamText().includes("after")).toBe(false)
        } finally {
            magerie.terminal.killSession(id)
            stopMCPTransport()
            setMCPTransportPublic(true)
            _setAgentAccessDirForTests(null)
        }
    })
})
