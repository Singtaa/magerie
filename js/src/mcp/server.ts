import type { JSONRPCRequest, JSONRPCResponse, JSONRPCNotification, JSONRPCMessage, InitializeParams, InitializeResult, ToolCallParams, ToolCallResult, ToolDefinition, ResourceDefinition, ResourceTemplate, ResourceContent, MCPContext, ToolHandler, ResourceHandler, MCPServerOptions, ToolAnnotations, WindowInfo, MCPCaller } from "./types"

import { noteAgentCall } from "../record"
import { beginToolCall } from "./toolLog"
import { personAnswers } from "./personAnswers"
import {
    MCP_PROTOCOL_VERSION,
    SUPPORTED_PROTOCOL_VERSIONS,
    PARSE_ERROR,
    INVALID_REQUEST,
    METHOD_NOT_FOUND,
    INVALID_PARAMS,
    INTERNAL_ERROR,
} from "./types"

function isRequest(msg: JSONRPCMessage): msg is JSONRPCRequest {
    return "method" in msg && "id" in msg
}

function isNotification(msg: JSONRPCMessage): msg is JSONRPCNotification {
    return "method" in msg && !("id" in msg)
}

/** A client→server response, e.g. to a server-initiated sampling request. */
function isResponse(msg: JSONRPCMessage): msg is JSONRPCResponse {
    return !("method" in msg) && "id" in msg && ("result" in msg || "error" in msg)
}

/**
 * Transport-agnostic: processes message objects. Server→client notifications
 * go out via the onPushSSE option, never in handleMessage's return.
 */
export class MCPServer {
    private context: MCPContext
    private options: MCPServerOptions & { name: string; version: string }
    private initialized = false
    private tools = new Map<string, ToolHandler>()
    private resourceHandlers: ResourceHandler[] = []
    private subscriptions = new Map<string, Set<() => void>>()
    private eventUnsubscribers: Array<() => void> = []

    constructor(context: MCPContext, options?: MCPServerOptions) {
        this.context = context
        this.options = {
            ...options,
            name: options?.name ?? "magerie",
            version: options?.version ?? "1.0.0",
        }
        this.setupEventForwarding()
    }

    registerTool(handler: ToolHandler): void {
        this.tools.set(handler.definition.name, handler)
    }

    /** A registered tool's MCP annotations (readOnlyHint: it changes
     *  nothing), or undefined for an unknown tool. */
    toolAnnotations(name: string): ToolAnnotations | undefined {
        const tool = this.tools.get(name)
        return tool ? (tool.definition.annotations ?? {}) : undefined
    }

    /** This server's window, as magerie://windows describes it. */
    window(): WindowInfo | undefined {
        return this.context.listWindows()[0]
    }

    registerResourceHandler(handler: ResourceHandler): void {
        this.resourceHandlers.push(handler)
    }

    /**
     * Null for notifications. A long-running tool call (awaited bake) returns a
     * Promise; the transport defers the HTTP response until it resolves.
     */
    handleMessage(msg: JSONRPCMessage, caller?: MCPCaller): JSONRPCResponse | null | Promise<JSONRPCResponse> {
        if (isNotification(msg)) {
            this.handleNotification(msg)
            return null
        }

        if (isRequest(msg)) {
            return this.handleRequest(msg, caller)
        }

        // A stray client→server response: this server initiates no requests,
        // so there is nothing to route it to, but it is not malformed.
        if (isResponse(msg)) {
            return null
        }

        return null
    }

    dispose(): void {
        for (const unsub of this.eventUnsubscribers) {
            unsub()
        }
        this.eventUnsubscribers = []
        this.subscriptions.clear()
    }

    private handleRequest(req: JSONRPCRequest, caller?: MCPCaller): JSONRPCResponse | Promise<JSONRPCResponse> {
        try {
            if (!this.initialized && req.method !== "initialize" && req.method !== "ping") {
                return this.respondError(req.id, INVALID_REQUEST, "Server not initialized. Send 'initialize' first.")
            }

            // The catalogs are returned whole, so a cursor is one we never minted.
            const listMethods = req.method === "tools/list" || req.method === "resources/list" || req.method === "resources/templates/list"
            if (listMethods && (req.params as Record<string, unknown> | undefined)?.cursor !== undefined) {
                return this.respondError(req.id, INVALID_PARAMS, "Pagination is not supported; this list has no cursor.")
            }

            switch (req.method) {
                case "initialize":
                    return this.respond(req.id, this.handleInitialize(req.params as unknown as InitializeParams))
                case "ping":
                    return this.respond(req.id, {})
                case "tools/list":
                    return this.respond(req.id, this.handleToolsList())
                case "tools/call": {
                    const toolParams = req.params as unknown as ToolCallParams
                    if (!this.tools.has(toolParams.name)) {
                        return this.respondError(req.id, INVALID_PARAMS, `Unknown tool: ${toolParams.name}`)
                    }
                    // Record Mode: an agent's call is a result the take keeps.
                    noteAgentCall(toolParams.name, toolParams.arguments ?? {})
                    // The instance's log, and any dialog suppressed meanwhile (toolLog.ts).
                    const finish = beginToolCall(toolParams.name)
                    const outcome = this.handleToolsCall(toolParams, caller)
                    if (outcome instanceof Promise) {
                        // Rejections become tool errors (isError), not protocol errors,
                        // as in the sync catch below.
                        return outcome.then(
                            r => this.respond(req.id, finish(r)),
                            e => this.respond(req.id, finish({
                                content: [{ type: "text", text: `Tool error: ${withArgumentHint(this.tools.get(toolParams.name)!.definition, toolParams.arguments ?? {}, e instanceof Error ? e.message : String(e))}` }],
                                isError: true,
                            })),
                        )
                    }
                    return this.respond(req.id, finish(outcome))
                }
                case "resources/list":
                    return this.respond(req.id, this.handleResourcesList())
                case "resources/templates/list":
                    return this.respond(req.id, this.handleResourceTemplatesList())
                case "resources/read":
                    return this.respond(req.id, this.handleResourcesRead(req.params as Record<string, unknown>))
                case "resources/subscribe":
                    return this.respond(req.id, this.handleResourceSubscribe(req.params as Record<string, unknown>))
                case "resources/unsubscribe":
                    return this.respond(req.id, this.handleResourceUnsubscribe(req.params as Record<string, unknown>))
                default:
                    return this.respondError(req.id, METHOD_NOT_FOUND, `Unknown method: ${req.method}`)
            }
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e)
            return this.respondError(req.id, INTERNAL_ERROR, message)
        }
    }

    private handleNotification(notif: JSONRPCNotification): void {
        switch (notif.method) {
            case "notifications/initialized":
                break
            case "notifications/cancelled":
                // Not implemented: an awaited tool call runs to completion.
                break
        }
    }

    private handleInitialize(params: InitializeParams): InitializeResult {
        this.initialized = true
        // Echo the client's version when supported; else offer our latest and
        // the client decides.
        const requested = params?.protocolVersion
        const protocolVersion = requested && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
            ? requested
            : MCP_PROTOCOL_VERSION
        const given = this.options.instructions
        const instructions = typeof given === "function" ? given() : given
        return {
            protocolVersion,
            capabilities: {
                tools: { listChanged: true },
                resources: { subscribe: true, listChanged: false },
            },
            serverInfo: {
                name: this.options.name,
                version: this.options.version,
            },
            ...(instructions ? { instructions } : {}),
        }
    }

    private handleToolsList(): { tools: ToolDefinition[] } {
        const tools: ToolDefinition[] = []
        for (const handler of this.tools.values()) {
            tools.push(handler.definition)
        }
        return { tools }
    }

    private handleToolsCall(params: ToolCallParams, caller?: MCPCaller): ToolCallResult | Promise<ToolCallResult> {
        const handler = this.tools.get(params.name)
        if (!handler) {
            return {
                content: [{ type: "text", text: `Unknown tool: ${params.name}` }],
                isError: true,
            }
        }

        // Before anything else: the edit would land behind a dialog the user
        // has not answered, and that answer can replace the board (#710).
        const prompt = handler.changesBoard ? this.context.getBlockingPrompt?.() : null
        if (prompt) {
            return {
                content: [{ type: "text", text: blockedByPrompt(params.name, prompt, this.context.agentOwned?.() ?? this.context.isHeadless()) }],
                isError: true,
            }
        }

        const misspelled = misspelledArgument(handler.definition, params.arguments ?? {})
        if (misspelled) {
            return { content: [{ type: "text", text: `Tool error: ${misspelled}` }], isError: true }
        }

        // The history steps the call makes are the agent's (the changes tool
        // tells them from the person's, mcp/agentSession.ts). An async call's
        // count until it settles, except a person's own input meanwhile. A
        // read-only call makes none, so a long one (changes' wait) opens
        // nothing; nor does one that says it leaves the board alone (a take's
        // export, whose video would show the agent sign, #1499).
        const leavesBoard = handler.definition.annotations?.readOnlyHint === true || handler.changesBoard === false
        const endAgentCall = leavesBoard ? undefined : this.context.beginAgentCall?.()
        try {
            const out = handler.handle(params.arguments ?? {}, this.context, caller)
            if (endAgentCall && out instanceof Promise) return out.finally(endAgentCall)
            endAgentCall?.()
            return out
        } catch (e) {
            endAgentCall?.()
            const message = withArgumentHint(handler.definition, params.arguments ?? {}, e instanceof Error ? e.message : String(e))
            return {
                content: [{ type: "text", text: `Tool error: ${message}` }],
                isError: true,
            }
        }
    }

    private handleResourcesList(): { resources: ResourceDefinition[] } {
        const resources: ResourceDefinition[] = []
        for (const handler of this.resourceHandlers) {
            if (handler.resources) {
                resources.push(...handler.resources)
            }
            if (handler.dynamicResources) {
                resources.push(...handler.dynamicResources(this.context))
            }
        }
        return { resources }
    }

    private handleResourceTemplatesList(): { resourceTemplates: ResourceTemplate[] } {
        const templates: ResourceTemplate[] = []
        for (const handler of this.resourceHandlers) {
            if (handler.templates) {
                templates.push(...handler.templates)
            }
        }
        return { resourceTemplates: templates }
    }

    private handleResourcesRead(params: Record<string, unknown>): { contents: ResourceContent[] } {
        const uri = params.uri as string
        if (!uri) {
            throw new Error("Missing required parameter: uri")
        }

        for (const handler of this.resourceHandlers) {
            if (handler.matches(uri)) {
                return { contents: handler.read(uri, this.context) }
            }
        }

        for (const handler of this.resourceHandlers) {
            const hint = handler.hint?.(uri)
            if (hint) throw new Error(`No handler for resource: ${uri}. ${hint}`)
        }
        const templates = this.handleResourceTemplatesList().resourceTemplates.map(t => t.uriTemplate)
        throw new Error(`No handler for resource: ${uri}. URI forms: ${templates.join(", ")}; resources/list names the rest.`)
    }

    private handleResourceSubscribe(params: Record<string, unknown>): Record<string, never> {
        const uri = params.uri as string
        if (!uri) {
            throw new Error("Missing required parameter: uri")
        }

        if (!this.subscriptions.has(uri)) {
            this.subscriptions.set(uri, new Set())
        }

        return {}
    }

    private handleResourceUnsubscribe(params: Record<string, unknown>): Record<string, never> {
        const uri = params.uri as string
        if (uri) {
            this.subscriptions.delete(uri)
        }
        return {}
    }

    private setupEventForwarding(): void {
        this.eventUnsubscribers.push(
            this.context.on("graphChanged", (windowId) => {
                this.notifyResourceChanged(`magerie://window/${windowId}/graph`)
            }),
            this.context.on("pipelineChanged", (windowId) => {
                this.notifyResourceChanged(`magerie://window/${windowId}/pipeline`)
            }),
            this.context.on("windowsChanged", () => {
                this.notifyResourceChanged("magerie://windows")
            }),
        )
    }

    private notifyResourceChanged(uri: string): void {
        // Only for resources someone subscribed to.
        if (this.subscriptions.has(uri)) {
            const notification: JSONRPCNotification = {
                jsonrpc: "2.0",
                method: "notifications/resources/updated",
                params: { uri },
            }
            // SSE only: POST responses are single objects (2025-11-25 forbids
            // batch arrays). No SSE client: dropped (the client re-reads resources).
            if (this.options.hasSSEClients?.()) {
                this.options.onPushSSE?.(JSON.stringify(notification))
            }
        }
    }

    pushToSSE(msg: object): void {
        this.options.onPushSSE?.(JSON.stringify(msg))
    }

    private respond(id: string | number, result: unknown): JSONRPCResponse {
        return { jsonrpc: "2.0", id, result }
    }

    private respondError(id: string | number, code: number, message: string): JSONRPCResponse {
        return { jsonrpc: "2.0", id, error: { code, message } }
    }
}

/** Why a tool that changes the board did not run while the app waits on the
 *  user (#710): what is up, that reads still work, and who unblocks it: on a
 *  headless board the agent answers with recover_document, in a person's
 *  window only the person does (#1254). */
function blockedByPrompt(tool: string, prompt: string, headless: boolean): string {
    const lead = `Blocked: Magerie is showing the "${prompt}" dialog, and it has not been answered. ` +
        `${tool} changes the board, so it waits for that answer. ` +
        `Reads (read_output, search_nodes, the magerie:// resources) still work. `
    return headless
        ? lead + `This headless Magerie is yours: answer with recover_document (choice "restore" or "dismiss"; magerie call recover_document '{"choice":"restore"}'), then call ${tool} again.`
        : lead + personAnswers(prompt).replace(/^Refused: /, "") + ` Once it is answered, call ${tool} again.`
}

/** A missing required argument names the key the caller probably meant
 *  (agents sent `path` to export_image and got only "Missing required
 *  parameter: filePath"). Only an error gains text. */
function withArgumentHint(def: ToolDefinition, args: Record<string, unknown>, message: string): string {
    const missing = message.match(/^Missing required parameter: (\w+)$/)?.[1]
    if (!missing) return message
    const props = Object.keys((def.inputSchema.properties ?? {}) as Record<string, unknown>)
    const unknown = Object.keys(args).filter(k => !props.includes(k))
    const meant = unknown.find(k => namesMatch(k, missing))
    if (meant) return `${message} ("${meant}": did you mean "${missing}"?)`
    return `${message}. ${def.name} takes: ${props.join(", ")}${unknown.length > 0 ? `; unknown: ${unknown.join(", ")}` : ""}`
}

/** "path" ~ "filePath", "node_id" ~ "nodeId": one name's words (camelCase or
 *  snake/kebab) are a run of the other's. Whole words only: "id" is not "width". */
function namesMatch(given: string, declared: string): boolean {
    const words = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
    const a = words(given), b = words(declared)
    const runOf = (short: string[], long: string[]) =>
        short.length > 0 && long.some((_, i) => short.every((w, j) => long[i + j] === w))
    return runOf(a, b) || runOf(b, a)
}

/** An unknown key that names a declared OPTIONAL key the caller left out is
 *  refused before the tool runs: dropped, the call went ahead on the default
 *  (save_document with `path` saved over the open file instead of to the named
 *  one). Unrelated extra keys are left alone. */
function misspelledArgument(def: ToolDefinition, args: Record<string, unknown>): string | undefined {
    const props = Object.keys((def.inputSchema.properties ?? {}) as Record<string, unknown>)
    if (props.length === 0) return undefined
    const absent = props.filter(p => !(p in args))
    for (const k of Object.keys(args)) {
        if (props.includes(k)) continue
        const meant = absent.find(p => namesMatch(k, p))
        if (meant) return `Unknown parameter "${k}": did you mean "${meant}"? ${def.name} takes: ${props.join(", ")}`
    }
    return undefined
}
