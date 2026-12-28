// magerie://docs/sl (SL stage 2c, docs/archive/design/sl-node-design.md section 5): the
// reference an agent reads before writing a Shader node's code. Its lists come
// from the pinned package's tables, so these tests hold the generator to the
// tables and the prose to the node, and drive the agent's loop through the
// real MCP server: setParams on `code`, codeSync back.

import { describe, test, expect, repoPath } from "./framework"
import { BUILTINS, SOURCE_INPUTS, INPUT_DOCS, NOT_YET, SL_SDF_PARAM_NAMES } from "onejs-sl/tables"
import { compileSL, generateSLDocs, SL_DOCS_EXAMPLE } from "../src/sl"
import { createMCPServer, BOARD_INSTRUCTIONS, getAllTools } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import { createMCPContext, isCodeSourceNode } from "../src/mcp/createContext"
import { createGraphNode, syncCodeNodeManifest } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { parseSLForSync } from "../src/nodes/generators/sl"
import type { MCPAppRefs } from "../src/mcp/types"

function rpc(server: ReturnType<typeof createMCPServer>, method: string, params?: Record<string, unknown>): JSONRPCResponse {
    return server.handleMessage({ jsonrpc: "2.0", id: Math.random(), method, params } as JSONRPCRequest) as JSONRPCResponse
}

function initialized(server: ReturnType<typeof createMCPServer>): ReturnType<typeof createMCPServer> {
    rpc(server, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0" } })
    return server
}

/** Refs whose dispatch runs the REAL sync (syncCodeNodeManifest with the
 *  Shader node's parser), as useGraphPipelineSync does in the app. */
function refsFor(graph: Graph): MCPAppRefs {
    const dispatch = (a: NodeGraphAction) => {
        if (a.type === "paramChange") {
            graph.nodes = graph.nodes.map(n => n.id === a.nodeId ? { ...n, params: { ...n.params, [a.paramKey]: a.value } } : n)
        }
        if (a.type === "nodeButtonPress" && (a as { buttonKey?: string }).buttonKey === "syncManifest") {
            const synced = syncCodeNodeManifest(graph.nodes, graph.connections, (a as { nodeId: string }).nodeId, parseSLForSync)
            graph.nodes = synced.nodes
            graph.connections = synced.connections
        }
    }
    return {
        getGraph: () => graph,
        getDocumentName: () => "test.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: dispatch,
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
    }
}

describe("SL docs: generated from the package's tables", () => {
    const docs = generateSLDocs()

    test("every input the package has is described, with its type", () => {
        // The host's inputs and the ones built from them (texel, centered).
        for (const name of Object.keys(SOURCE_INPUTS)) {
            const doc = INPUT_DOCS[name as keyof typeof INPUT_DOCS]
            expect(doc.length > 0).toBe(true)
            expect(docs.includes(`| \`${name}\` |`)).toBe(true)
            expect(docs.includes(doc)).toBe(true)
        }
        expect(docs.includes("| `uv` | float2 |")).toBe(true)
        expect(docs.includes("| `time` | float |")).toBe(true)
        expect(docs.includes("| `centered` | float2 |")).toBe(true)
    })

    test("every built-in is listed, the special ones with their usage", () => {
        for (const [name, b] of Object.entries(BUILTINS)) {
            if (b.kind === "value") expect(docs.includes(`| \`${name}(`)).toBe(true)
            else expect(docs.includes(`\`${name === "sdf" ? "sdf.<shape>" : name}(`)).toBe(true)
        }
        // Names come from the table: optional ones past the least count in brackets.
        expect(docs.includes("| `lerp(x, y, s)` |")).toBe(true)
        expect(docs.includes("| `fbm(p, [octaves])` |")).toBe(true)
    })

    test("a name that is not spellable yet is not offered as a built-in", () => {
        // Liveness: the package does list some.
        expect(Object.keys(NOT_YET).length > 0).toBe(true)
        for (const name of Object.keys(NOT_YET)) {
            expect(docs.includes(`| \`${name}(`)).toBe(false)
            expect(docs.includes(`- \`${name}\`: `)).toBe(true)
        }
    })

    test("every SDF shape is listed with its parameters", () => {
        for (const [shape, names] of Object.entries(SL_SDF_PARAM_NAMES)) {
            expect(docs.includes(`\`sdf.${shape}(${["p", ...names].join(", ")})\``)).toBe(true)
        }
        expect(docs.includes("`sdf.circle(p, r)`")).toBe(true)
    })

    test("the example compiles, and its declarations are the ports the text names", () => {
        const compiled = compileSL(SL_DOCS_EXAMPLE)
        expect(compiled.ok).toBe(true)
        const sync = parseSLForSync(SL_DOCS_EXAMPLE)
        expect(sync.errors.length).toBe(0)
        expect(sync.inputs.map(i => `${i.name}:${i.type}`).join(",")).toBe("rings:float,tint:color,src:image")
        expect(docs.includes(SL_DOCS_EXAMPLE.trimEnd())).toBe(true)
    })

    test("the Magerie specifics are stated: linear light, hex, straight alpha; no OneJS note", () => {
        expect(docs.includes("`0.5` is lighter than mid grey")).toBe(true)
        // uv is the pixel's centre and runs bottom up (the package's own line
        // for it, onejs-sl 0.1.9).
        expect(docs.includes("| `uv` | float2 | The centre of this pixel in the output, 0 to 1 on each axis, with y up. |")).toBe(true)
        expect(docs.includes("returns straight alpha")).toBe(true)
        // The OneJS note went with OneJS 3.7.0, which compiles a program of
        // any size. The language's own caps stay: the package's checker
        // refuses a fifth texture or a seventeenth uniform (sl-package).
        expect(docs.includes("OneJS note")).toBe(false)
        expect(docs.includes("OneJS refuses")).toBe(false)
        expect(docs.includes("registers")).toBe(false)
        expect(docs.includes("At most 8 textures and 64 uniforms.")).toBe(true)
        expect(docs.includes("inputValues")).toBe(true)
        // No em dash reaches an agent-facing page either.
        expect(docs.includes("—")).toBe(false)
    })
})

describe("SL docs: the MCP surface", () => {
    test("magerie://docs/sl is listed and reads as the generated markdown", () => {
        const server = initialized(createMCPServer(createMCPContext(refsFor({ nodes: [], connections: [] }))))
        const list = rpc(server, "resources/list").result as { resources: Array<{ uri: string; mimeType?: string }> }
        const entry = list.resources.find(r => r.uri === "magerie://docs/sl")
        expect(entry?.mimeType).toBe("text/markdown")
        const read = rpc(server, "resources/read", { uri: "magerie://docs/sl" }).result as { contents: Array<{ text: string }> }
        expect(read.contents[0].text).toBe(generateSLDocs())
    })

    test("the orientation and graph_action point a Shader node's author at it", () => {
        expect(BOARD_INSTRUCTIONS.includes("magerie://docs/sl")).toBe(true)
        const graphAction = getAllTools().find(t => t.definition.name === "graph_action")!
        expect(graphAction.definition.description.includes("Shader nodes (sl)")).toBe(true)
        expect(graphAction.definition.description.includes("magerie://docs/sl")).toBe(true)
    })
})

describe("SL docs: the agent's loop on a Shader node", () => {
    function setCode(graph: Graph, code: string): { success: boolean; codeSync?: { error: string | null; inputs: Array<{ id: string; type: string }> } } {
        const server = initialized(createMCPServer(createMCPContext(refsFor(graph))))
        const res = rpc(server, "tools/call", {
            name: "graph_action",
            arguments: { actions: [{ action: "setParams", nodeId: "sh", params: { code } }] },
        })
        const rows = ((res.result as Record<string, unknown>).structuredContent as { results: Array<Record<string, unknown>> }).results
        return rows[0] as ReturnType<typeof setCode>
    }

    test("a Shader node is a code-source node for MCP", () => {
        expect(isCodeSourceNode("sl")).toBe(true)
    })

    test("setParams code returns the declarations as ports, then a placed error that keeps them", () => {
        const graph: Graph = { nodes: [createGraphNode({ type: "sl", x: 0, y: 0, id: "sh" })], connections: [] }
        const good = setCode(graph, SL_DOCS_EXAMPLE)
        expect(good.success).toBe(true)
        expect(good.codeSync!.error).toBe(null)
        expect(good.codeSync!.inputs.map(p => `${p.id}:${p.type}`).join(",")).toBe("sh-in-rings:number,sh-in-tint:color,sh-in-src:image")

        // A GLSL spelling: the error names the line and the HLSL word, and the
        // ports stay as they were so the wires survive the typo.
        const bad = setCode(graph, SL_DOCS_EXAMPLE.replace("lerp(", "mix("))
        expect(bad.codeSync!.error!.startsWith("Line 11:")).toBe(true)
        expect(bad.codeSync!.error!.includes("lerp")).toBe(true)
        expect(bad.codeSync!.inputs.map(p => p.id).join(",")).toBe("sh-in-rings,sh-in-tint,sh-in-src")
    })
})

/** The Handbook's Shader page (magerie.com/docs/code-nodes), a copy of it. */
function handbookCodeNodes(): string {
    const r = magerie.fs.readFile(repoPath("js/tests/fixtures/handbook/code-nodes.md"))
    if (!r.ok) throw new Error(`code-nodes.md: ${r.error.message}`)
    return r.value
}

/** The page's ```sl blocks. A Windows checkout has core.autocrlf on
 *  (.gitattributes pins only *.sh and *.mage), so the page arrives with CRLF
 *  line ends there: normalise them before matching. */
function slBlocks(markdown: string): string[] {
    return [...markdown.replace(/\r\n/g, "\n").matchAll(/```sl\n([\s\S]*?)```/g)].map(m => m[1])
}

describe("magerie://docs/sl: the Handbook's SL examples", () => {
    test("a Windows checkout's CRLF page finds the same blocks", () => {
        const page = handbookCodeNodes()
        const lf = page.replace(/\r\n/g, "\n")
        expect(`CRLF blocks ${slBlocks(lf.replace(/\n/g, "\r\n")).length}`).toBe(`CRLF blocks ${slBlocks(lf).length}`)
    })

    test("every sl block on the code-nodes page compiles", () => {
        const page = handbookCodeNodes()
        const blocks = slBlocks(page)
        // Liveness: the page has its examples (attributes, raymarch, trail, ...).
        expect(`sl blocks found: ${blocks.length >= 3 ? "3 or more" : blocks.length}`).toBe("sl blocks found: 3 or more")
        const failures: string[] = []
        for (const block of blocks) {
            // The attribute block lists uniforms alone: give it a main.
            const source = /\bmain\s*\(/.test(block) ? block : `${block}\nfloat4 main() { return float4(0, 0, 0, 1); }\n`
            const r = compileSL(source)
            if (!r.ok) failures.push(`${r.error.message}: ${block.split("\n")[0]}`)
        }
        expect(failures).toEqual([])
    })
})
