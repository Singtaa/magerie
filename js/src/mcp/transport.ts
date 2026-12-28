// Bridges the native HTTP server (magerie.mcp.*) to MCPServer.

import { createMCPServer } from "./index"
import { boardInstructions } from "./instructions"
import { mapUiArgv, uiSurface, UI_UNAVAILABLE } from "./uiTools"
import { instanceLabel, targetId } from "./instance"
import { boardShortText } from "./boardShort"
import type { MCPContext, GraphSnapshot, WindowInfo, JSONRPCRequest, JSONRPCNotification, JSONRPCResponse, ContentBlock, ToolDefinition, ToolCallResult, MCPTransportOptions } from "./types"
import { MCP_LOOPBACK_HOST, MCP_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from "./types"
import type { MCPServer } from "./server"
import { registerSuiteGlobal } from "../utils"
import { answerVoiceOp } from "./voiceCli"
import type { TransportRequest, TransportResponse } from "../magerie"

let activeServer: MCPServer | null = null
let requestedPort = 0
/** A request reached this server, so a client knows it by its port. */
let requestServed = false
let lastGoodToken = ""
/** Public (the Agent Server switch, or the dev env port) vs shell-only: a
 *  server kept up by Terminal-node demand alone with the switch off (A0,
 *  docs/agent-review.md). Shell-only takes nothing but this app's shells'
 *  per-launch credential and advertises nothing. */
let serverPublic = true

/** Live, no restart, so the port every open shell was spawned with stays
 *  good. Also tells the native runtime file whether to name the server. */
export function setMCPTransportPublic(isPublic: boolean): void {
    const wasPublic = serverPublic
    serverPublic = isPublic
    magerie.mcp.setAdvertised(isPublic)
    // A stream opened while public would keep receiving notifications. A
    // shell's own client reconnects with its credential; nobody else gets in.
    if (wasPublic && !isPublic) magerie.mcp.closeSSEConnections()
}

// A suite that mounts the server with the Agent Server switch off leaves
// both the flag and the runtime file's advertised bit off.
registerSuiteGlobal("MCP transport public", {
    capture: () => serverPublic,
    restore: startup => setMCPTransportPublic(startup),
})

/** Re-read from ~/.magerie/mcp-token per request, so a Rotate (here or in
 *  another running instance) takes effect at once. Writes are atomic; a failed
 *  read keeps the last good token. */
function liveToken(): string {
    const read = readValidToken(magerie.fs.join(magerieDir(), "mcp-token"))
    if (read) lastGoodToken = read
    return lastGoodToken
}

/** Consecutive ports tried when a foreign process (a second Magerie, another
 *  dev tool) holds the configured one. Why 30: nothing finds a server by
 *  scanning (the runtime file names the bound port), so the range only bounds
 *  how far a bind strays from the port asked for into ones other software may
 *  listen on, and how many Magerie servers share one base port: every window
 *  of every running Magerie has its own (docs/design/driving-magerie.md), and
 *  headless agents start at 7970 (docs/design/headless.md). Past it the server
 *  stays off and says why. */
const PORT_FALLBACK_RANGE = 30

/** Tests: the server the running transport answers with, to call it as an
 *  agent's request reaches it. */
export function _activeMCPServerForTests(): MCPServer | null {
    return activeServer
}

export function startMCPTransport(options: MCPTransportOptions): boolean {
    if (activeServer) {
        stopMCPTransport()
    }

    const server = createMCPServer(options.context, {
        instructions: boardInstructions,
        onPushSSE: (data: string) => {
            magerie.mcp.pushSSEEvent(data)
        },
        // Exactly-once: over SSE when a stream is open, else dropped (the
        // client re-reads resources). Never piggybacked onto POST responses.
        hasSSEClients: () => magerie.mcp.getSSEConnectionCount() > 0,
    })
    activeServer = server

    lastGoodToken = ensureToken()
    requestedPort = options.port
    requestServed = false

    const answer = createTransportHandler(server, {
        token: liveToken,
        isPublic: () => serverPublic,
        isShellAuthorization: (header) => magerie.mcp.isShellAuthorization(header),
    })
    const handler: typeof answer = (request) => {
        requestServed = true
        return answer(request)
    }
    // Before the bind: the runtime file the bind publishes must already say
    // whether this server is advertised.
    magerie.mcp.setAdvertised(serverPublic)

    // The runtime file and any client registration carry the bound port.
    let boundPort = 0
    for (let candidate = options.port; candidate < options.port + PORT_FALLBACK_RANGE; candidate++) {
        if (magerie.mcp.startServer(candidate, handler)) {
            boundPort = candidate
            break
        }
    }

    if (boundPort > 0) {
        // Native publishes the bound port in ~/.magerie/run/<pid>.info.
        retireDiscoveryConnectionInfo()
        console.log(`MCP server started on http://127.0.0.1:${boundPort}/mcp`)
    } else {
        activeServer = null
        console.log(`MCP server: ports ${options.port}-${options.port + PORT_FALLBACK_RANGE - 1} all in use, skipping`)
    }

    return boundPort > 0
}

export function stopMCPTransport(): void {
    if (activeServer) {
        activeServer.dispose()
        activeServer = null
    }
    magerie.mcp.stopServer()
}

/** MAGERIE_MCP_PORT, or 0. */
export function getMCPEnvPort(): number {
    return magerie.mcp.getEnvPort()
}

export function isMCPTransportRunning(): boolean {
    return magerie.mcp.isRunning()
}

/** 0 when never started. When the bound port differs, a client with a
 *  copied (static) config still points here and would send this port's
 *  holder the token, so Settings says so. */
export function getMCPTransportRequestedPort(): number {
    return requestedPort
}

/** Another live Magerie of this user serves on `port`, per its
 *  runtime file. It holds the same token, so a copied config pointed there
 *  leaks nothing. */
export function otherMagerieOnPort(port: number): boolean {
    return (magerie.mcp?.otherInstanceOnPort?.(port) ?? 0) > 0
}

/**
 * Helper-based clients (Claude Code headersHelper, Codex
 * http_headers_helper, the `magerie` command) read the new token on their
 * next connection; a copied static config stops working until copied again.
 * False when the file could not be written.
 */
export function rotateMCPToken(): boolean {
    const dirPath = magerieDir()
    magerie.fs.ensurePrivateDir(dirPath)
    const fresh = magerie.crypto.randomHex(24)
    const wrote = magerie.fs.writeFileAtomic(magerie.fs.join(dirPath, "mcp-token"), fresh, { mode: 0o600 })
    if (!wrote.ok) return false
    lastGoodToken = fresh
    return true
}

/** False once a client has reached the running server: moving its port would
 *  cut that client off. */
export function canMoveMCPTransport(): boolean {
    return isMCPTransportRunning() && !requestServed && magerie.mcp.getSSEConnectionCount() === 0
}

export function getMCPTransportPort(): number {
    return magerie.mcp.getPort()
}

/** A missing MCP-Protocol-Version header is allowed (older clients negotiate
 *  via the initialize body). */
const SUPPORTED_PROTOCOL_VERSION_SET = new Set<string>(SUPPORTED_PROTOCOL_VERSIONS)

/** FIFO-evicted. Localhost, so small. */
const MAX_SESSIONS = 32

/** An absent Accept is allowed. */
function acceptsEventStream(accept: string): boolean {
    if (!accept) return true
    const a = accept.toLowerCase()
    return a.includes("text/event-stream") || a.includes("text/*") || a.includes("*/*")
}

/** The session is unknown (e.g. the server restarted): re-run initialize. */
function unknownSessionResponse(): TransportResponse {
    return {
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Unknown session. Re-run initialize." } }),
    }
}

/** Native keeps the query string; a client appending one must not fall off
 *  the endpoint. */
function stripQuery(rawPath: string): string {
    const q = rawPath.indexOf("?")
    return q < 0 ? rawPath : rawPath.slice(0, q)
}

// /cli: every harness can run a command, so the `magerie` CLI is the
// universal way to drive the board. It is a dumb curl / Invoke-WebRequest
// wrapper, so this does the JSON-RPC framing and answers PLAIN TEXT (exit code
// = HTTP status). Same gates as /mcp and the same tools underneath
// (server.handleMessage): one board API.
//
//   POST /cli  {"op":"tools"}                         -> tool list (name, description, input schema)
//   POST /cli  {"op":"call","tool":T,"args":{...}}    -> the tool's text content; 422 when the tool reports an error
//   POST /cli  {"op":"read","uri":U}                  -> the resource's text
//   POST /cli  {"op":"resources"}                     -> resource list + templates
//   POST /cli  {"op":"board"}                         -> windows + the active window's graph (the "look around" call)
//   POST /cli  {"op":"board","form":"short"}          -> the same in a few lines: window, node ids, types, names, wires
//                                                        (`magerie board`; --full sends "full", as a bare op does)
//   POST /cli  {"op":"ui","argv":["click","my-btn"]}  -> `magerie ui <verb> [args]`: positional args mapped onto the
//                                                        ui_* tools server-side (uiTools.ts); 422 when the binary has
//                                                        no injection surface (needs --test or --dev-ui)
//   POST /cli  {"op":"voice","listener":L,"name":N,"folder":F,"wait":S}   -> `magerie voice`: the poke the person sends from the Voice
//                                                        Notes panel to N, waiting up to S (at most 45) s; empty when none came (voiceCli.ts)
//   POST /cli  {"op":"voice","leave":true,"listener":L,"name":N,"folder":F}  -> `magerie voice --leave`: L, or every listener named N (in F), off the list at once
//   POST /cli  {"op":"voice","read":"N","plain":P}  -> `magerie voice --read N [--plain]`: this window's voice note N (the words,
//                                                        the marks as a guess, the laser strokes, the changes; plain: no guesses)
//   POST /cli  {"op":"voice","read":"N","track":true}  -> `--track`: note N's track as JSON (docs/design/voice-notes.md 10.2g)
//   POST /cli  {"op":"voice","read":"N","at":T}    -> `--at N T`: what was under the pointer at T, each playhead, in two lines
//   POST /cli  {"op":"voice","read":"N","over":ID}  -> `--over N ID`: the cursor's and the laser's spans on node ID

//   Every op may also carry, from the CLI's router (src/tools/route):
//     guard   how the CLI reached this window: "frontmost-read" (nothing named,
//             several open) or "frontmost" (--target frontmost). A change is
//             refused then (409), so a write never lands on a guessed board.
//     open    how many windows and headless instances are open, for the message.
//   Every answer carries X-Magerie-Target: the window and document it acted
//   on, which the CLI prints on stderr (docs/design/driving-magerie.md).

type CliOp = (
    | { op: "tools" }
    | { op: "call"; tool: string; args?: Record<string, unknown> }
    | { op: "read"; uri: string }
    | { op: "resources" }
    | { op: "board"; form?: "short" | "full" }
    | { op: "ui"; argv?: string[] }
    | { op: "voice"; listener?: string; name?: string; folder?: string; wait?: number; leave?: boolean; read?: string; plain?: boolean; track?: boolean; at?: string; over?: string }
) & { guard?: string; open?: number; client?: string; pictureBack?: boolean }

/** Whether `--target frontmost` may change the board: by default it only
 *  reads, a provisional rule. The frontmost window moves when the
 *  person clicks, which is how a change lands on the wrong board. */
const FRONTMOST_WRITES = false

/** Whether the op can change the board: a tool without readOnlyHint, or a ui
 *  verb whose tool has none. An unknown tool is left to fail as unknown. */
function cliOpWrites(server: MCPServer, op: CliOp): boolean {
    if (op.op === "call") {
        const a = typeof op.tool === "string" ? server.toolAnnotations(op.tool) : undefined
        return a !== undefined && a.readOnlyHint !== true
    }
    if (op.op === "ui") {
        const mapped = mapUiArgv(Array.isArray(op.argv) ? op.argv.map(String) : [])
        if ("error" in mapped) return false
        const a = server.toolAnnotations(mapped.tool)
        return a !== undefined && a.readOnlyHint !== true
    }
    return false
}

/** 409 when the CLI reached this window by a guess and the op would change it. */
function guardRefusal(server: MCPServer, op: CliOp): TransportResponse | null {
    if (op.guard !== "frontmost-read" && op.guard !== "frontmost") return null
    if (!cliOpWrites(server, op)) return null
    if (op.guard === "frontmost" && FRONTMOST_WRITES) return null
    const open = typeof op.open === "number" && op.open > 1 ? op.open : 0
    const why = op.guard === "frontmost"
        ? "--target frontmost is for reads only: the frontmost window changes when the person clicks."
        : `${open > 1 ? open : "Several"} Magerie windows are open, so a change needs --target.`
    return cliText(409, `magerie: ${why} Nothing was changed. Name the window: magerie --target <target> ... (the list follows).`)
}

/** "4242/w2 \"Ogre board\" /Users/me/ogre.mage": what this answer acted on. */
function actedOn(server: MCPServer): string {
    const w = server.window()
    const doc = w ? `"${w.documentName}" ${w.filePath ?? "untitled"}${w.isDirty ? " (unsaved)" : ""}` : ""
    return `${targetId()} ${doc}`.replace(/[\r\n]+/g, " ").trim()
}

function cliText(status: number, body: string): TransportResponse {
    // The shell side ends the line itself, so a body ending in "\n" would
    // double-space.
    return { status, contentType: "text/plain; charset=utf-8", body: body.replace(/\n+$/, "") }
}

/** Images are described, not dumped: a shell wants files, and picture
 *  (filePath) and export_image write them (path-jailed). */
/** The call failed, for a script: the tool says isError, or its answer is
 *  {success: false} (a graph_action batch with a failed row, a press that
 *  wrote nothing). Exit 22 either way, with the whole answer, so `&&` stops
 *  and the rows still say which step failed (the cold agent runs of 3 Dec
 *  2026 read exit 0 as done). */
function toolFailed(result: ToolCallResult): boolean {
    if (result.isError) return true
    const s = result.structuredContent as { success?: unknown } | undefined
    return s !== undefined && s !== null && typeof s === "object" && s.success === false
}

function contentToText(content: ContentBlock[] | undefined): string {
    if (!content || content.length === 0) return ""
    return content.map(c => {
        if (c.type === "text") return c.text
        const bytes = Math.floor((c.data?.length ?? 0) * 3 / 4)
        return `[image ${c.mimeType}, ~${bytes} bytes; to see it from a shell: magerie picture <node> -o <file.png>]`
    }).join("\n")
}

/** `magerie --host` (pictureBack): the picture travels back as bytes, so
 *  nothing is written on this machine for the far CLI to fetch, and no write
 *  guard or temp folder decides whether it can. The body is the PNG's base64
 *  on the first line, then the answer's text, where "@MAGERIE_OUT@" stands
 *  for the path the near CLI writes the bytes to. A tool's inline image
 *  (picture, picture_board, picture_sheet: no filePath) gives its facts with
 *  that filePath; ui_screenshot's file is read, then deleted. */
const PICTURE_BACK_TYPE = "application/x-magerie-picture"

function pictureBack(tool: string, result: ToolCallResult): TransportResponse | null {
    const content = result.content ?? []
    const image = content.find(c => c.type === "image")
    if (image && image.data) {
        const facts = content.find(c => c.type === "text")
        let text = JSON.stringify({ filePath: "@MAGERIE_OUT@" }, null, 2)
        try {
            const parsed = facts?.text ? JSON.parse(facts.text) as unknown : {}
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) text = JSON.stringify({ ...parsed, filePath: "@MAGERIE_OUT@" }, null, 2)
        } catch { /* not JSON: the path alone */ }
        return { status: 200, contentType: PICTURE_BACK_TYPE, body: `${image.data}\n${text}` }
    }
    if (tool === "ui_screenshot") {
        const path = content.find(c => c.type === "text")?.text?.trim() ?? ""
        if (!path) return null
        const read = magerie.fs.readFileBase64(path)
        magerie.fs.delete(path)
        if (!read.ok) return cliText(500, `magerie: could not read the screenshot back: ${read.error.message}`)
        return { status: 200, contentType: PICTURE_BACK_TYPE, body: `${read.value}\n@MAGERIE_OUT@` }
    }
    return null
}

/** "claude-code 2.1.4" from an initialize's clientInfo; "" when it sent none. */
function clientName(info: unknown): string {
    if (!info || typeof info !== "object") return ""
    const { name, version } = info as { name?: unknown; version?: unknown }
    if (typeof name !== "string" || name.trim() === "") return ""
    const said = typeof version === "string" && version.trim() !== "" ? `${name.trim()} ${version.trim()}` : name.trim()
    return said.slice(0, 80)
}

async function rpc(server: MCPServer, id: number, method: string, params?: unknown): Promise<JSONRPCResponse> {
    const outcome = server.handleMessage({ jsonrpc: "2.0", id, method, params } as JSONRPCRequest, { client: "magerie-cli" })
    const res = outcome instanceof Promise ? await outcome : outcome
    if (!res) return { jsonrpc: "2.0", id, error: { code: -32603, message: "No response" } }
    return res
}

export async function handleCliRequest(server: MCPServer, body: string, cliState: { initialized: boolean }): Promise<TransportResponse> {
    const res = await answerCli(server, body, cliState)
    return { ...res, headers: [...(res.headers ?? []), { key: "X-Magerie-Target", value: actedOn(server) }] }
}

async function answerCli(server: MCPServer, body: string, cliState: { initialized: boolean }): Promise<TransportResponse> {
    let op: CliOp
    try {
        op = JSON.parse(body) as CliOp
    } catch {
        // Every Windows agent measured hit this: cmd and PowerShell strip or
        // rewrite inline quotes. Name the two forms no shell quoting touches.
        return cliText(400, "magerie: the request is not JSON. Tool arguments typed inline lose their quotes in cmd, PowerShell and Git Bash: " +
            "put them in a file and pass @file (magerie call <tool> @args.json), or pipe them in with -.")
    }
    if (!op || typeof op !== "object" || typeof op.op !== "string") return cliText(400, "magerie: missing op")

    // The server insists on initialize-first. Not awaited: initialize is
    // synchronous, and an await would run the first tool call in a microtask,
    // after the native dispatch and outside its one React batch.
    if (!cliState.initialized) {
        server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "magerie-cli", version: "1" } } } as JSONRPCRequest)
        cliState.initialized = true
    }

    const refused = guardRefusal(server, op)
    if (refused) return refused

    switch (op.op) {
        case "tools": {
            const res = await rpc(server, 1, "tools/list")
            if (res.error) return cliText(500, res.error.message)
            const tools = (res.result as { tools: ToolDefinition[] }).tools
            const lines = tools.map(t => `${t.name}\n  ${t.description ?? ""}\n  input: ${JSON.stringify(t.inputSchema)}`)
            return cliText(200, lines.join("\n\n"))
        }
        case "call": {
            if (typeof op.tool !== "string" || op.tool === "") return cliText(400, "magerie: call needs a tool name")
            if (op.args !== undefined && (typeof op.args !== "object" || op.args === null || Array.isArray(op.args))) {
                return cliText(400, "magerie: tool arguments must be a JSON object")
            }
            const res = await rpc(server, 1, "tools/call", { name: op.tool, arguments: op.args ?? {} })
            // An unknown tool or bad arguments is the tool refusing, as far as
            // a script is concerned: exit 22 with the reason, like any refusal.
            if (res.error) return cliText(422, res.error.message)
            const result = res.result as ToolCallResult
            if (op.pictureBack === true && !toolFailed(result)) {
                const back = pictureBack(op.tool, result)
                if (back) return back
            }
            return cliText(toolFailed(result) ? 422 : 200, contentToText(result.content))
        }
        case "read": {
            if (typeof op.uri !== "string" || op.uri === "") return cliText(400, "magerie: read needs a resource uri")
            const res = await rpc(server, 1, "resources/read", { uri: op.uri })
            if (res.error) return cliText(404, res.error.message)
            const contents = (res.result as { contents: Array<{ text?: string; blob?: string; mimeType?: string }> }).contents ?? []
            return cliText(200, contents.map(c => c.text ?? (c.blob ? `[binary ${c.mimeType ?? ""}]` : "")).join("\n"))
        }
        case "resources": {
            const list = await rpc(server, 1, "resources/list")
            const templates = await rpc(server, 2, "resources/templates/list")
            const a = (list.result as { resources?: Array<{ uri: string; description?: string }> } | undefined)?.resources ?? []
            const b = (templates.result as { resourceTemplates?: Array<{ uriTemplate: string; description?: string }> } | undefined)?.resourceTemplates ?? []
            return cliText(200, [
                ...a.map(r => `${r.uri}\n  ${r.description ?? ""}`),
                ...b.map(r => `${r.uriTemplate}\n  ${r.description ?? ""}`),
            ].join("\n\n"))
        }
        case "board": {
            const win = await rpc(server, 1, "resources/read", { uri: "magerie://windows" })
            if (win.error) return cliText(500, win.error.message)
            const winText = ((win.result as { contents: Array<{ text?: string }> }).contents ?? []).map(c => c.text ?? "").join("\n")
            let active = ""
            let windows: Array<WindowInfo & { graphUri?: string }> = []
            let activeId = ""
            try {
                const parsed = JSON.parse(winText) as { windows?: Array<WindowInfo & { graphUri?: string }> }
                windows = parsed.windows ?? []
                const w = windows.find(x => x.isActive) ?? windows[0]
                activeId = w?.id ?? ""
                active = w?.graphUri ?? (w ? `magerie://window/${w.id}/graph` : "")
            } catch {
                // Not JSON: report what we have.
            }
            if (!active) return cliText(200, winText)
            const graph = await rpc(server, 2, "resources/read", { uri: active })
            const graphText = graph.error ? graph.error.message
                : ((graph.result as { contents: Array<{ text?: string }> }).contents ?? []).map(c => c.text ?? "").join("\n")
            if (op.form === "short" && !graph.error) {
                try {
                    return cliText(200, boardShortText(instanceLabel(), windows, activeId, JSON.parse(graphText) as GraphSnapshot))
                } catch {
                    // Not a graph (an error text): the full answer says what it is.
                }
            }
            // Several instances can run: say which one answered.
            return cliText(200, `# ${instanceLabel()}\n# windows\n${winText}\n# graph ${active}\n${graphText}`)
        }
        case "ui": {
            if (!uiSurface()) return cliText(422, UI_UNAVAILABLE)
            const argv = Array.isArray(op.argv) ? op.argv.map(String) : []
            const mapped = mapUiArgv(argv)
            if ("error" in mapped) return cliText(400, mapped.error)
            const res = await rpc(server, 1, "tools/call", { name: mapped.tool, arguments: mapped.args })
            if (res.error) return cliText(400, res.error.message)
            const result = res.result as ToolCallResult
            if (op.pictureBack === true && !toolFailed(result)) {
                const back = pictureBack(mapped.tool, result)
                if (back) return back
            }
            return cliText(toolFailed(result) ? 422 : 200, contentToText(result.content))
        }
        case "voice":
            return answerVoiceOp(op)
        default:
            return cliText(400, `magerie: unknown op '${(op as { op: string }).op}'. Known: tools, call, read, resources, board, ui, voice`)
    }
}

function withSession(headers: Array<{ key: string; value: string }>, sessionId: string): Array<{ key: string; value: string }> {
    return sessionId ? [{ key: "Mcp-Session-Id", value: sessionId }, ...headers] : headers
}

/** Constant-time for equal lengths, so token checks don't leak via timing. */
function constantTimeEquals(a: string, b: string): boolean {
    if (a.length !== b.length) return false
    let diff = 0
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
    return diff === 0
}

function isAuthorized(authHeader: string, token: string): boolean {
    if (!authHeader) return false
    const m = authHeader.match(/^Bearer\s+(.+)$/i)
    if (!m) return false
    return constantTimeEquals(m[1].trim(), token)
}

/**
 * Separate from startMCPTransport so it is testable without the native
 * server.
 *
 * Security posture (loopback, on by default; shell-only while the switch is off):
 *   - Any request carrying an Origin is rejected with 403 (`isAllowedOrigin`):
 *     only non-browser clients are served, so a browser is never one of ours.
 *   - Host is validated (`isAllowedHost`) as a second rebinding guard.
 *   - No CORS surface: no Access-Control-* header is ever sent, and OPTIONS
 *     is not a public preflight (it needs the bearer like any method).
 *
 * Sessions (Streamable HTTP): `initialize` mints an id returned in
 * `Mcp-Session-Id`. An unknown id (e.g. after a restart) gets a 404 so the
 * client re-initializes instead of wedging on `-32600 Server not
 * initialized`; a missing id is lenient.
 */
export function createTransportHandler(
    server: MCPServer,
    opts: {
        sessionIdFactory?: () => string
        /** Or a getter read per request (production: the token file, so a
         *  Rotate reaches every running instance). */
        token?: string | (() => string)
        /** False while shell-only: every request without the shell
         *  credential gets a bare 404, public paths included, so nothing
         *  outside the app learns there is a server. Default: public. */
        isPublic?: () => boolean
        /** The header carries this app's Terminal-node shell credential
         *  (which stays native). Accepted beside `token` when public, alone
         *  when shell-only. Default: never. */
        isShellAuthorization?: (header: string) => boolean
        /** Production parks the socket natively; tests inject a collector
         *  for async paths (awaited tools, /cli). */
        completeRequest?: (requestId: number, response: TransportResponse) => void
    } = {},
): (request: TransportRequest) => TransportResponse {
    const complete = opts.completeRequest ?? ((id: number, r: TransportResponse) => { magerie.mcp.completeRequest(id, r) })
    const makeSessionId = opts.sessionIdFactory ?? generateSessionId
    const tokenOpt = opts.token
    const currentToken = typeof tokenOpt === "function" ? tokenOpt : () => tokenOpt ?? ""
    const isPublic = opts.isPublic ?? (() => true)
    const isShellAuthorization = opts.isShellAuthorization ?? (() => false)
    // Insertion order is the FIFO eviction order.
    const sessions = new Set<string>()
    // Each session's client, from its initialize: who a tool call came from.
    const clients = new Map<string, string>()
    const cliState = { initialized: false }
    const addSession = (sid: string) => {
        if (sessions.size >= MAX_SESSIONS) {
            const oldest = sessions.values().next().value
            if (oldest !== undefined) { sessions.delete(oldest); clients.delete(oldest) }
        }
        sessions.add(sid)
    }

    const route = (request: TransportRequest): TransportResponse | Promise<TransportResponse> => {
        // Reject DNS rebinding: a malicious webpage that re-resolves its
        // hostname to 127.0.0.1 still sends its real Origin/Host, neither of
        // which is in the loopback allowlist.
        if (!isAllowedOrigin(request.origin)) {
            return { status: 403, contentType: "application/json", body: JSON.stringify({ error: "Forbidden: origin not allowed" }) }
        }
        if (!isAllowedHost(request.host)) {
            return { status: 403, contentType: "application/json", body: JSON.stringify({ error: "Forbidden: host not allowed" }) }
        }

        // Shell-only: anyone else gets a bare 404 on every path, the public
        // ones included: no pointer, no server card, no hint that a
        // credential would help.
        const fromShell = request.authorization !== "" && isShellAuthorization(request.authorization)
        if (!fromShell && !isPublic()) {
            return { status: 404, contentType: "application/json", body: JSON.stringify({ error: "Not found" }) }
        }

        const path = stripQuery(request.path)

        // SEP-1649 server card (draft shape): no secrets and WITHOUT bearer
        // auth, so discovery-capable clients find the endpoint before they
        // have credentials.
        if (path === "/.well-known/mcp/server-card.json") {
            if (request.method !== "GET") {
                return { status: 405, contentType: "application/json", body: JSON.stringify({ error: "Method not allowed." }) }
            }
            return {
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    name: "magerie",
                    title: "Magerie",
                    description: "Magerie's built-in MCP server: node-graph authoring, painting, playback transport, image import/export.",
                    protocolVersion: MCP_PROTOCOL_VERSION,
                    transport: { type: "streamable-http", endpoint: "/mcp" },
                    authentication: { type: "bearer" },
                }),
            }
        }

        // Measured: an agent not told about the `magerie` command finds the
        // port with lsof and probes `/` first. No auth, no secrets.
        if (path === "/" || path === "") {
            if (request.method !== "GET") {
                return { status: 405, contentType: "application/json", body: JSON.stringify({ error: "Method not allowed.", help: agentServerPointer() }) }
            }
            return { status: 200, contentType: "text/plain; charset=utf-8", body: agentServerPointer() + "\n" }
        }

        const isCli = path === "/cli" || path === "/cli/"
        if (!isCli && path !== "/mcp" && path !== "/mcp/") {
            return { status: 404, contentType: "application/json", body: JSON.stringify({ error: "Not found. MCP endpoint is /mcp", help: agentServerPointer() }) }
        }

        if (request.mcpProtocolVersion && !SUPPORTED_PROTOCOL_VERSION_SET.has(request.mcpProtocolVersion)) {
            return { status: 400, contentType: "application/json", body: JSON.stringify({ error: `Unsupported MCP-Protocol-Version: ${request.mcpProtocolVersion}` }) }
        }

        // No token configured only in tests. A web attacker past the origin
        // gate still can't read the token file.
        const token = currentToken()
        if (token && !fromShell && !isAuthorized(request.authorization, token)) {
            return {
                status: 401,
                contentType: "application/json",
                body: JSON.stringify({ error: "Unauthorized: a valid Bearer token is required", help: agentServerPointer() }),
                headers: [{ key: "WWW-Authenticate", value: "Bearer" }],
            }
        }

        if (isCli) {
            if (request.method !== "POST") return cliText(405, "magerie: POST only")
            return handleCliRequest(server, request.body, cliState)
        }

        const sid = request.mcpSessionId
        // A missing id is lenient: initialize has none yet, and spec-lax
        // clients keep working.
        const sessionUnknown = sid !== "" && !sessions.has(sid)

        // SSE stream for server-to-client messages.
        if (request.method === "GET") {
            if (sessionUnknown) return unknownSessionResponse()
            if (!acceptsEventStream(request.accept)) {
                return { status: 406, contentType: "application/json", body: JSON.stringify({ error: "Not Acceptable: an SSE stream requires Accept: text/event-stream" }) }
            }
            return {
                status: 200,
                contentType: "text/event-stream",
                body: "",
                isSSE: true,
                headers: withSession([{ key: "Cache-Control", value: "no-cache" }], sid),
            }
        }

        // Idempotent.
        if (request.method === "DELETE") {
            if (sid) { sessions.delete(sid); clients.delete(sid) }
            return { status: 204, contentType: "", body: "" }
        }

        if (request.method !== "POST") {
            return { status: 405, contentType: "application/json", body: JSON.stringify({ error: "Method not allowed. Use POST for JSON-RPC." }) }
        }

        let msg: unknown
        try {
            msg = JSON.parse(request.body)
        } catch {
            return {
                status: 400,
                contentType: "application/json",
                body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }),
            }
        }

        const method = (msg && typeof msg === "object") ? (msg as { method?: string }).method : undefined
        const isInitialize = method === "initialize"

        if (!isInitialize && sessionUnknown) return unknownSessionResponse()

        // A long-running tool call (awaited bake) returns a Promise; the
        // response is deferred for it.
        const outcome = server.handleMessage(msg as JSONRPCRequest | JSONRPCNotification, { client: clients.get(sid), ...(sid ? { session: sid } : {}) })

        // initialize is synchronous, so the Promise path never mints.
        let responseSid = sid
        if (isInitialize && outcome && !(outcome instanceof Promise) && !outcome.error) {
            responseSid = makeSessionId()
            addSession(responseSid)
            const client = clientName((msg as { params?: { clientInfo?: unknown } }).params?.clientInfo)
            if (client) clients.set(responseSid, client)
        }

        const finalize = (response: Awaited<typeof outcome>): TransportResponse => {
            // Notifications and responses.
            if (!response) {
                return { status: 202, contentType: "application/json", body: "", headers: withSession([], responseSid) }
            }
            // 2025-11-25 forbids batch arrays, so notifications go over SSE,
            // never piggybacked here.
            return {
                status: 200,
                contentType: "application/json",
                body: JSON.stringify(response),
                headers: withSession([{ key: "MCP-Protocol-Version", value: MCP_PROTOCOL_VERSION }], responseSid),
            }
        }

        if (outcome instanceof Promise) {
            return outcome.then(finalize)
        }
        return finalize(outcome)
    }

    return (request: TransportRequest): TransportResponse => {
        const resp = route(request)
        if (resp instanceof Promise) {
            // handleMessage never rejects (tool errors resolve to isError
            // results); the catch still closes the socket with a well-formed
            // error rather than leaking it to the sweep.
            resp.then(
                r => complete(request.requestId, r),
                () => complete(request.requestId, {
                    status: 200,
                    contentType: "application/json",
                    body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error completing deferred request" } }),
                }),
            )
            return { status: 0, contentType: "", body: "", deferred: true }
        }
        return resp
    }
}

function generateSessionId(): string {
    // 128 bits: not a secret, but unguessable so a session can't be hijacked.
    return `magerie-${magerie.crypto.randomHex(16)}`
}

/**
 * Second DNS-rebinding guard beside isAllowedOrigin: a browser that re-resolved
 * `evil.com` to 127.0.0.1 still sends `Host: evil.com`. The port is ignored.
 * An absent Host (CLI clients, HTTP/1.0) is allowed: they have full machine
 * access already.
 */
export function isAllowedHost(host: string): boolean {
    if (!host) return true
    let h = host.trim().toLowerCase()
    // IPv6 is bracketed: [::1]:7896
    if (h.startsWith("[")) {
        const end = h.indexOf("]")
        if (end < 0) return false
        h = h.slice(1, end)
    } else {
        const colon = h.indexOf(":")
        if (colon >= 0) h = h.slice(0, colon)
    }
    return h === "localhost" || h === "127.0.0.1" || h === "::1"
}

/**
 * Allowed only with NO Origin header. Every supported client (Claude Code,
 * Codex, the `magerie` CLI, scripts) is a non-browser client and sends none;
 * browsers always do, so a request with one is a web page: a foreign origin
 * is DNS rebinding, a loopback one some other localhost app. No CORS surface
 * at all. The spec's "MUST validate Origin" is met by rejecting every one.
 */
export function isAllowedOrigin(origin: string): boolean {
    return origin === ""
}

/** Tests point the agent-access files at a scratch dir (never the user's
 *  real ~/.magerie); null restores the default. */
let agentDirOverride: string | null = null
export function _setAgentAccessDirForTests(dir: string | null): void {
    agentDirOverride = dir
}

function magerieDir(): string {
    return agentDirOverride ?? magerie.fs.agentDir
}

/** 24 CSPRNG bytes as lowercase hex; anything else stored is replaced. */
const TOKEN_PATTERN = /^[0-9a-f]{48}$/

function readValidToken(path: string): string | null {
    try {
        if (!magerie.fs.exists(path)) return null
        const read = magerie.fs.readFile(path)
        const value = read.ok ? read.value.trim() : ""
        return TOKEN_PATTERN.test(value) ? value : null
    } catch {
        return null
    }
}

/** A token an older build kept only in mcp.json. */
function legacyDiscoveryToken(): string | null {
    try {
        const read = magerie.fs.readFile(discoveryFilePath())
        if (!read.ok) return null
        const token = (JSON.parse(read.value) as { token?: unknown }).token
        return typeof token === "string" && TOKEN_PATTERN.test(token) ? token : null
    } catch {
        return null
    }
}

function discoveryFilePath(): string {
    return magerie.fs.join(magerieDir(), "mcp.json")
}

function isWindowsFs(): boolean {
    return magerie.fs.separator === "\\"
}

function shellQuote(path: string, windows: boolean): string {
    if (!/[\s'"&()]/.test(path)) return path
    return windows ? `"${path}"` : `'${path.replace(/'/g, "'\\''")}'`
}

function cliCommandPath(): string {
    return cliCommandPathFor(isWindowsFs())
}

/**
 * The line a person pastes to their own agent (Settings > Integrations, "Use
 * with your AI agent"): what Magerie is, the command to start from, and this
 * build's command by full path for a shell where `magerie` is not on PATH yet
 * (a terminal opened before the install). Nodes first: an agent left to
 * itself wrote per-pixel JavaScript (the cold runs of 3 Dec 2026).
 */
export function agentPromptLine(): string {
    return "Use Magerie, the node-graph art app on this computer. In a shell, run \"magerie help\" first " +
        `(if magerie is not found: ${cliCommandPath()} help). Build with its nodes, not per-pixel code.`
}

/** Joined with the host's separator: the helper is only ever written in the
 *  host's flavour; only tests ask for the other. */
function cliCommandPathFor(win: boolean, resourceDir?: string): string {
    const res = resourceDir ?? magerie.fs.bundleResourceDir
    if (!res) return win ? "magerie.cmd" : "magerie"
    return shellQuote(magerie.fs.join(magerie.fs.join(res, "bin"), win ? "magerie.cmd" : "magerie"), win)
}

/**
 * For whoever finds the port untold: cold agents probed `/` and hunted for
 * the token, never finding the `magerie` command even on PATH. So `GET /`, a
 * 401 and a 404 all name the command by full path, and the header helper. No
 * secrets.
 */
function agentServerPointer(): string {
    const win = isWindowsFs()
    const helper = win ? "%USERPROFILE%\\.magerie\\mcp-auth-helper.cmd" : "~/.magerie/mcp-auth-helper.sh"
    return [
        // Several instances can run: say which one answered.
        `This is the agent server of ${instanceLabel()} (this computer only).`,
        "",
        "From a shell, use the magerie command. It finds this server and sends the access token for you:",
        `  ${cliCommandPath()} help`,
        "",
        "MCP clients: POST /mcp (Streamable HTTP). For the Authorization header, run the helper:",
        `  ${helper}`,
    ].join("\n")
}

/** What an agent can change and what is not possible yet, for the README.
 *  The cold round of 22 Nov (docs/develop-your-own-tool.md, Part 2b) had 8 of
 *  10 runs read the app's compiled code for these answers. */
function agentReachLines(win: boolean): string[] {
    const library = magerie.fs.userLibraryDir || (win ? "%USERPROFILE%\\.magerie\\user-library" : "~/.magerie/user-library")
    return [
        "What you can change, and what is not possible yet:",
        "  Boards: nodes, wires, settings, painting, export and save (magerie help all).",
        "  The person's own commands: an extension (magerie read magerie://docs/extensions;",
        "    magerie extension new | list | check | run). Each runs from a key, an",
        "    Action Bar slot or magerie extension run, as one undo step.",
        "  The Action Bar, the 10 slots at the bottom of the board: a person fills it.",
        "    A slot holds a node group, a colour, a lasso selection, a brush, one of",
        "    the app's commands or an extension's, or a tool.",
        "  Keys: Settings > Keyboard Shortcuts binds the app's commands and extensions'.",
        "  Brushes: a Brush node shows all its settings (Advanced) or its category's",
        "    fixed Simple set. Only its Shape and Grain images take wires, not its",
        "    settings, and no brush names its own sliders yet.",
        `  Library: ${library}`,
        "    Each .mage there offers its brushes, images and subgraphs whose",
        "    export badge is on (graph_action setExported) in every project, under",
        "    the Library (Shift+Tab on the board), in a Magerie started after it lands.",
        "    The agent server refuses a save under a hidden folder: save elsewhere,",
        "    then copy it into this folder, making the folder first if it is missing.",
        "    A library brush is not in the paint brush picker: drag it in from that",
        "    tab and turn on its badge. magerie library lists what each offers.",
        "  Build scripts and extensions write pictures (exportImage), boards (save)",
        "    and text files (writeFile).",
        "  3D: a Mesh node's ops, joints and clips (magerie tools: mesh), its pictures",
        "    from a named view or a camera of yours (magerie tools: picture), and its",
        "    .glb export, the one model format (no FBX or OBJ).",
        "  Decimate (Triangles) thins a mesh; Bake takes a dense High mesh onto a lighter",
        "    one (Normal, Occlusion, Curvature, Height maps in its UVs).",
        "  Not yet in 3D: a picture of a Scene node, LODs, automatic remesh, a video",
        "    of a mesh.",
        "  Not yet: panels, tabs, toolbar buttons, tool sizes, or a strip of your own.",
    ]
}

/** ~/.magerie/README: the same pointer, where an agent looking for the
 *  token lands. */
function buildAgentReadme(): string {
    const win = isWindowsFs()
    const shim = win ? "%USERPROFILE%\\.magerie\\bin\\magerie.cmd" : "~/.magerie/bin/magerie"
    return [
        "Magerie: files for AI agents.",
        "",
        "Use Magerie from any shell with the magerie command:",
        `  ${shim} help        (or, from this build: ${cliCommandPath()} help)`,
        // PowerShell reads %USERPROFILE% as a command name.
        ...(win ? [`In PowerShell: & "$env:USERPROFILE\\.magerie\\bin\\magerie.cmd" help`] : []),
        // On PATH since 3 Dec 2026 (docs/design/driving-magerie.md section 6).
        win
            ? "The installer puts magerie on the user PATH (a terminal opened since has it, Git Bash too). Below, magerie means that command."
            : "Below, magerie means that command: on PATH in a Terminal node, and in any shell once Magerie > Connect Claude Code (or Codex) to Magerie has run.",
        "Build with nodes (Noise, Gradient Map, Light From Height, Levels, Terrain, Mesh ...), not per-pixel",
        "JavaScript: nodes run on the GPU and the person can turn their knobs later. Name a node by id or label.",
        "",
        // First: checking pictures, where sessions still reached for numpy and
        // PIL, and thought Magerie meant the
        // agent server, whose ECONNREFUSED they met.
        "Checking pictures, one call each. Local: no running Magerie, no MCP server, nothing leaves this computer.",
        `  ${shim} run check.js      prints what check.js returns, as JSON. Its { file } paths are from its folder:`,
        "  stats({ file: \"a.png\" }, { mask: \"r > 1.25*g\", rows: 4 })   mean, rgb, value p10-p90, hue, sat, n",
        "  stats(a, { mask: { file: \"m.png\" }, box: { x: 0, y: 0, width: 64, height: 64 }, regions: { palm: { mask: m } } })",
        "  picture.compare({ file: \"run1.png\" }, { file: \"run2.png\" }, { threshold: 2 / 255 })   share changed, box",
        "  picture.edges(a, { mask: m, erode: 1, stretch: 2.9 })   hfedge.py's hard, sharp, streaks, flat, blotch",
        "  picture.sheet({ nodes: [{ file: \"a.png\" }, { file: \"b.png\" }], crop: { x: 96, y: 40, width: 64, height: 64 },",
        "    zoom: 2, blind: true, file: \"sheet.png\" }).key   2x crops, lettered A, B; the key is not drawn",
        "  A sheet's title: board.add(\"textImage\", { content: \"Try 9\" }) as a cell. Every option: run --types.",
        ...(win ? [`  ${shim} run --light check.js   draws on the CPU (WARP), off the graphics card: no GPU turn`] : []),
        "",
        // Then: it needs no running Magerie and no setting (agent
        // sessions that met the agent-server recipe first never found it).
        "A picture or a texture from a graph, no window needed (about a second to start):",
        `  ${shim} run build.js [-o out.mage] [-- args]`,
        "builds a board in a headless Magerie of its own, runs the script, and quits.",
        "Magerie need not be running, and a board open on screen does not change: to build on the person's",
        "board, name it (magerie --target <board> run build.js) or use the board commands below.",
        "build.js, a function body (or an ES module with export default):",
        "  const n = board.add(\"noise\", { scale: 6, tile: true })",
        "  const g = board.add(\"gradientMap\", {}); board.connect(n, g)",
        "  picture(g, { file: \"look.png\", size: 512 }); return pixels(g, { size: 64 }).width",
        `Its whole API: ${shim} run --types. Node types and params: ${shim} read magerie://nodes/catalog.`,
        "",
        "The person's open boards, through the agent server (Settings > Integrations > Agent Server).",
        "The command finds the running windows and sends the access token for you:",
        `  ${shim} list                        every window, by its board name`,
        `  ${shim} --target Foobar board       read the board named Foobar`,
        `  ${shim} --target Foobar import a.png   a picture onto it, where the person looks`,
        "With one window open no --target is needed. With several, a change needs one",
        "(exit 4 and the list), and a read goes to the frontmost window. Nothing waits",
        "past 50 s (exit 75: run magerie wait). Pictures without -o go to a printed path.",
        "",
        "A board of your own, with no window and nothing on the screen:",
        `  ${shim} start --name <name>`,
        `then add --target <name> to each command. Stop it with ${shim} --target <name> stop --discard`,
        "(a board with changes refuses a bare stop; --save writes them to the .mage it opened,",
        "and an untitled board saves first: magerie --target <name> save f.mage).",
        "",
        ...agentReachLines(win),
        "",
        "Claude Code: this line inside the settings object of your own settings stops the",
        "prompt each time (Magerie never writes it):",
        `  "permissions": {"allow": ["Bash(${win ? "magerie.cmd" : "~/.magerie/bin/magerie"}:*)", "Bash(magerie:*)"]}`,
        "",
        ...([
            ["mcp-token", "the access token. Keep it private."],
            [isWindowsFs() ? "mcp-auth-helper.cmd" : "mcp-auth-helper.sh", "prints the Authorization header, for MCP clients"],
            [win ? "run\\<pid>.info" : "run/<pid>.info", "one per running Magerie: its windows, their board names and ports"],
            [win ? "bin\\magerie.cmd" : "bin/magerie", "the magerie command of the Magerie started last"],
        ].map(([name, what]) => `  ${name.padEnd(21)}${what}`)),
        "Anything else here is Magerie's own.",
        "",
    ].join("\n")
}

/**
 * ~/.magerie/bin/magerie: a stable path to the `magerie` command, rewritten by
 * every Magerie run (docs/design/driving-magerie.md section 6). POSIX: the
 * CLI of the live Magerie started last (its run file's bin=), else this
 * build's. Windows: this build's. Nothing goes on PATH; the README names it.
 */
export function buildCliShim(isWindows: boolean, cliPath: string): string {
    if (isWindows) {
        return "@echo off\r\n" +
            "rem Magerie: the magerie command. Rewritten by each Magerie run.\r\n" +
            `"${cliPath.replace(/%/g, "%%")}" %*\r\n`
    }
    const baked = `'${cliPath.replace(/'/g, "'\\''")}'`
    return "#!/bin/sh\n" +
        "# Magerie: the magerie command of the live Magerie started last, else the\n" +
        "# build that wrote this. Rewritten by each Magerie run; safe to delete.\n" +
        "d=\"$(cd \"$(dirname \"$0\")/..\" 2>/dev/null && pwd)\"\n" +
        "best=\"\" t=-1\n" +
        "for f in \"$d\"/run/*.info; do\n" +
        "    [ -f \"$f\" ] || continue\n" +
        "    p=\"$(sed -n 's/^pid=//p' \"$f\" | head -1)\"\n" +
        "    case \"$p\" in ''|*[!0-9]*) continue ;; esac\n" +
        "    kill -0 \"$p\" 2>/dev/null || continue\n" +
        "    b=\"$(sed -n 's/^bin=//p' \"$f\" | head -1)\"\n" +
        "    [ -x \"$b/magerie\" ] || continue\n" +
        "    s=\"$(sed -n 's/^started=//p' \"$f\" | head -1)\"\n" +
        "    case \"$s\" in ''|*[!0-9]*) s=0 ;; esac\n" +
        "    [ \"$s\" -gt \"$t\" ] && { best=\"$b/magerie\"; t=\"$s\"; }\n" +
        "done\n" +
        `[ -n "$best" ] || best=${baked}\n` +
        "exec \"$best\" \"$@\"\n"
}

/** Windows' ~/.magerie/bin/magerie-route.cmd: the bundle's router, nothing
 *  echoed, so its stdout is the reply alone. */
function buildRouteShim(routeExe: string): string {
    return "@echo off\r\n" +
        "rem Magerie: the far end of magerie --host. Rewritten by each Magerie run.\r\n" +
        `"${routeExe.replace(/%/g, "%%")}" %*\r\n`
}

/**
 * Run per connection (Claude Code's `headersHelper`): emits the Authorization
 * header from the token file, so no client config holds the secret and a
 * rotation never invalidates a registration.
 */
export function buildAuthHelperScript(isWindows: boolean, resourceDir?: string): string {
    // Cold agents hunting for access cat this file first, so it names the
    // magerie command and where running instances are listed.
    if (isWindows) {
        return "@echo off\r\n" +
            "rem Magerie MCP auth helper. MCP clients run this per connection\r\n" +
            "rem (headersHelper); it emits the Authorization header from the\r\n" +
            "rem token Magerie maintains in %USERPROFILE%\\.magerie\\mcp-token.\r\n" +
            "rem An agent with a shell does not need this: run\r\n" +
            // cmd expands % before it sees REM, so a literal % in the install
            // path (a username may hold one; "%~" aborts the batch) is
            // doubled. %USERPROFILE% in the text lines expands harmlessly.
            `rem   ${cliCommandPathFor(true, resourceDir).replace(/%/g, "%%")} help\r\n` +
            "rem It finds the running Magerie and sends the token for you. Each\r\n" +
            "rem running Magerie is listed in %USERPROFILE%\\.magerie\\run\\.\r\n" +
            "set /p MAGERIE_MCP_TOKEN=<\"%USERPROFILE%\\.magerie\\mcp-token\"\r\n" +
            "echo {\"Authorization\": \"Bearer %MAGERIE_MCP_TOKEN%\"}\r\n"
    }
    return "#!/bin/sh\n" +
        "# Magerie MCP auth helper. MCP clients run this per connection\n" +
        "# (headersHelper); it emits the Authorization header from the token\n" +
        "# Magerie maintains in ~/.magerie/mcp-token.\n" +
        "# An agent with a shell does not need this: run\n" +
        `#   ${cliCommandPathFor(false, resourceDir)} help\n` +
        "# It finds the running Magerie and sends the token for you. Each\n" +
        "# running Magerie is listed in ~/.magerie/run/.\n" +
        "printf '{\"Authorization\": \"Bearer %s\"}' \"$(cat \"$HOME/.magerie/mcp-token\")\"\n"
}

/**
 * Persisted across launches, so static-header clients keep working until a
 * Rotate. `mcp-token` is the source of truth; an older build's mcp.json token
 * is adopted once. Writes are atomic and owner-only: a reader never sees a
 * half-written or briefly world-readable token, and ~/.magerie is 0700. A
 * first mint is exclusive, so two racing first launches agree on ONE token
 * instead of each answering 401 to the other's clients. Also writes the
 * auth-helper script and the README.
 */
export function ensureToken(): string {
    const dirPath = magerieDir()
    magerie.fs.ensurePrivateDir(dirPath)
    const tokenPath = magerie.fs.join(dirPath, "mcp-token")

    let token = readValidToken(tokenPath)
    if (!token) {
        const adopted = legacyDiscoveryToken()
        const candidate = adopted ?? magerie.crypto.randomHex(24)
        // Exclusive only when no file exists: an invalid one is replaced, not
        // deferred to.
        const exclusive = !magerie.fs.exists(tokenPath)
        const wrote = magerie.fs.writeFileAtomic(tokenPath, candidate, { mode: 0o600, exclusive })
        if (wrote.ok && wrote.value === "exists") {
            // Another instance minted first.
            token = readValidToken(tokenPath) ?? candidate
        } else {
            token = candidate
        }
    }

    // The native registration points Claude Code at this exact path. Atomic:
    // a client runs it per connection and must never run half a script.
    const win = isWindowsFs()
    const helperPath = magerie.fs.join(dirPath, win ? "mcp-auth-helper.cmd" : "mcp-auth-helper.sh")
    writeIfChanged(helperPath, buildAuthHelperScript(win), 0o755)
    writeIfChanged(magerie.fs.join(dirPath, "README"), buildAgentReadme(), 0o644)
    const res = magerie.fs.bundleResourceDir
    if (res) {
        const binDir = magerie.fs.join(dirPath, "bin")
        magerie.fs.mkdir(binDir, true)
        const cli = magerie.fs.join(magerie.fs.join(res, "bin"), win ? "magerie.cmd" : "magerie")
        writeIfChanged(magerie.fs.join(binDir, win ? "magerie.cmd" : "magerie"), buildCliShim(win, cli), 0o755)
        // The far end of `magerie --host <this PC>`: ssh lands in PowerShell
        // or cmd, and runs this. Elsewhere the magerie shim reaches it.
        if (win) writeIfChanged(magerie.fs.join(binDir, "magerie-route.cmd"), buildRouteShim(magerie.fs.join(magerie.fs.dirname(res), "magerie-route.exe")), 0o755)
    }
    return token
}

/** An atomic write only when the file differs: each is a write-through
 *  replace, 30-100 ms on Windows, four of them a start. */
function writeIfChanged(path: string, content: string, mode: number): void {
    const read = magerie.fs.readFile(path)
    if (read.ok && read.value === content) {
        // POSIX: a changed mode (a helper that lost its exec bit) is rewritten.
        const st = isWindowsFs() ? undefined : magerie.fs.stat(path)
        if (!st || (st.ok && (st.value.mode & 0o777) === mode)) return
    }
    magerie.fs.writeFileAtomic(path, content, { mode })
}

/** Connection fields older builds wrote into ~/.magerie/mcp.json. */
const LEGACY_CONNECTION_KEYS = ["port", "url", "token", "authorization", "protocol", "protocolVersion", "transport"]

/**
 * Take the connection info OUT of ~/.magerie/mcp.json: one file shared by
 * every instance, never removed and clobbered by the last to start, so a stale
 * one pointed clients at a port anybody could take. The endpoint is each
 * process's runtime file (~/.magerie/run/<pid>.info, removed on exit).
 * mcp.json keeps what other writers store in it (Claude Code's
 * `registeredWith`); an emptied file is removed.
 */
export function retireDiscoveryConnectionInfo(): void {
    try {
        const filePath = discoveryFilePath()
        if (!magerie.fs.exists(filePath)) return
        const read = magerie.fs.readFile(filePath)
        if (!read.ok) return
        let data: Record<string, unknown>
        try {
            data = JSON.parse(read.value) as Record<string, unknown>
        } catch {
            return  // not ours to rewrite blind
        }
        const stale = LEGACY_CONNECTION_KEYS.filter(k => k in data)
        if (stale.length === 0) return
        for (const k of stale) delete data[k]
        if (Object.keys(data).length === 0) {
            magerie.fs.delete(filePath)
        } else {
            magerie.fs.writeFileAtomic(filePath, JSON.stringify(data, null, 2), { mode: 0o600 })
        }
    } catch {
        // Best effort: nothing reads these fields.
    }
}
