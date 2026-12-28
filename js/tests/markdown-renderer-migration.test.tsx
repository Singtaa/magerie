// Tests the document-schema migration that converts standalone Markdown
// nodes into a Text + Markdown Renderer pair. Locks in the wire-protocol
// behaviour so saved .mage files with old Markdown nodes load cleanly
// after the embedded editor + content param are gone.

import { describe, test, expect } from "./framework"
import { migrateDocument, CURRENT_SCHEMA_VERSION } from "../src/document"

describe("Markdown -> Text + Renderer migration (2.1.0 -> 2.2.0)", () => {
    test("a single markdown node splits into a text + renderer pair with a connection", () => {
        const doc = {
            schemaVersion: "2.1.0" as const,
            graph: {
                nodes: [
                    {
                        id: "md-A",
                        type: "markdown",
                        x: 500,
                        y: 200,
                        params: { content: "# Hello\nbody.", mode: "display" },
                    },
                ],
                connections: [],
            },
        }

        const migrated = migrateDocument(doc) as typeof doc
        expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
        expect(migrated.graph.nodes.length).toBe(2)

        const renderer = migrated.graph.nodes.find(n => n.type === "markdown")
        const textNode = migrated.graph.nodes.find(n => n.type === "text")
        expect(renderer).toBeDefined()
        expect(textNode).toBeDefined()

        // Renderer reuses the original markdown id + position so existing
        // selection / instanceOf refs to it remain valid.
        expect(renderer!.id).toBe("md-A")
        expect(renderer!.x).toBe(500)
        expect(renderer!.y).toBe(200)
        expect(renderer!.params).toEqual({})

        // Text node sits 320px to the left at matching y, carrying the old
        // markdown content under the new `text` key.
        expect(textNode!.x).toBe(180)
        expect(textNode!.y).toBe(200)
        expect((textNode!.params as { text?: string }).text).toBe("# Hello\nbody.")
    })

    test("a connection from text.out-text -> markdown.in-text is added", () => {
        const doc = {
            schemaVersion: "2.1.0" as const,
            graph: {
                nodes: [
                    { id: "md-A", type: "markdown", x: 0, y: 0, params: { content: "x", mode: "display" } },
                ],
                connections: [],
            },
        }
        const migrated = migrateDocument(doc) as typeof doc
        const textNode = migrated.graph.nodes.find(n => n.type === "text")!
        const conn = migrated.graph.connections.find(
            c => c.toNodeId === "md-A" && c.toPortId === "md-A-in-text",
        )
        expect(conn).toBeDefined()
        expect(conn!.fromNodeId).toBe(textNode.id)
        expect(conn!.fromPortId).toBe(`${textNode.id}-out-text`)
    })

    test("empty content still produces a paired text node (with empty text)", () => {
        const doc = {
            schemaVersion: "2.1.0" as const,
            graph: {
                nodes: [
                    { id: "md-A", type: "markdown", x: 0, y: 0, params: { content: "", mode: "display" } },
                ],
                connections: [],
            },
        }
        const migrated = migrateDocument(doc) as typeof doc
        const textNode = migrated.graph.nodes.find(n => n.type === "text")!
        expect((textNode.params as { text?: string }).text).toBe("")
    })

    test("the `mode` param is dropped from the migrated renderer", () => {
        const doc = {
            schemaVersion: "2.1.0" as const,
            graph: {
                nodes: [
                    { id: "md-A", type: "markdown", x: 0, y: 0, params: { content: "x", mode: "text" } },
                ],
                connections: [],
            },
        }
        const migrated = migrateDocument(doc) as typeof doc
        const renderer = migrated.graph.nodes.find(n => n.type === "markdown")!
        expect((renderer.params as { mode?: unknown }).mode).toBeUndefined()
        expect((renderer.params as { content?: unknown }).content).toBeUndefined()
    })

    test("text-id collision falls back to a suffixed candidate", () => {
        // A node already occupies the natural `md-A-text` id, so the migration
        // must mint a non-colliding alternative without disturbing it.
        const doc = {
            schemaVersion: "2.1.0" as const,
            graph: {
                nodes: [
                    { id: "md-A-text", type: "text", x: -1000, y: 0, params: { text: "preexisting" } },
                    { id: "md-A", type: "markdown", x: 0, y: 0, params: { content: "Hi", mode: "display" } },
                ],
                connections: [],
            },
        }
        const migrated = migrateDocument(doc) as typeof doc
        const preExisting = migrated.graph.nodes.find(n => n.id === "md-A-text")
        expect(preExisting).toBeDefined()
        expect((preExisting!.params as { text?: string }).text).toBe("preexisting")

        // A new text node must exist with a different id and the markdown content.
        const newText = migrated.graph.nodes.find(
            n => n.type === "text" && n.id !== "md-A-text" && (n.params as { text?: string }).text === "Hi"
        )
        expect(newText).toBeDefined()

        const conn = migrated.graph.connections.find(c => c.toNodeId === "md-A")
        expect(conn).toBeDefined()
        expect(conn!.fromNodeId).toBe(newText!.id)
    })

    test("multiple markdown nodes each migrate independently", () => {
        const doc = {
            schemaVersion: "2.1.0" as const,
            graph: {
                nodes: [
                    { id: "md-A", type: "markdown", x: 0, y: 0, params: { content: "A", mode: "display" } },
                    { id: "md-B", type: "markdown", x: 600, y: 0, params: { content: "B", mode: "display" } },
                ],
                connections: [],
            },
        }
        const migrated = migrateDocument(doc) as typeof doc
        const renderers = migrated.graph.nodes.filter(n => n.type === "markdown")
        const texts = migrated.graph.nodes.filter(n => n.type === "text")
        expect(renderers.length).toBe(2)
        expect(texts.length).toBe(2)
        expect(migrated.graph.connections.length).toBe(2)
    })

    test("a markdown node nested inside a subgraph sidecar is also migrated", () => {
        // Container nodes carry a `subgraph: { nodes, connections }` sidecar.
        // The migration walks each sidecar so in-subgraph Markdown nodes
        // don't end up as orphan renderers without a Text source.
        const doc = {
            schemaVersion: "2.1.0" as const,
            graph: {
                nodes: [
                    {
                        id: "sg-1",
                        type: "subgraph",
                        x: 0,
                        y: 0,
                        params: {},
                        subgraph: {
                            nodes: [
                                { id: "inner-md", type: "markdown", x: 0, y: 0, params: { content: "inner", mode: "display" } },
                            ],
                            connections: [],
                        },
                    },
                ],
                connections: [],
            },
        }
        const migrated = migrateDocument(doc) as typeof doc
        const subgraph = migrated.graph.nodes.find(n => n.id === "sg-1") as
            { subgraph?: { nodes: Array<{ type: string; params?: Record<string, unknown> }>; connections: unknown[] } }
        const innerNodes = subgraph?.subgraph?.nodes ?? []
        const innerRenderer = innerNodes.find(n => n.type === "markdown")
        const innerText = innerNodes.find(n => n.type === "text")
        expect(innerRenderer).toBeDefined()
        expect(innerText).toBeDefined()
        expect((innerText!.params as { text?: string }).text).toBe("inner")
        expect((subgraph?.subgraph?.connections ?? []).length).toBe(1)
    })

    test("documents with no markdown nodes pass through cleanly (just version bump)", () => {
        const doc = {
            schemaVersion: "2.1.0" as const,
            graph: {
                nodes: [
                    { id: "img", type: "image", x: 0, y: 0, params: {} },
                ],
                connections: [],
            },
        }
        const migrated = migrateDocument(doc) as typeof doc
        expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
        expect(migrated.graph.nodes.length).toBe(1)
        expect(migrated.graph.nodes[0].type).toBe("image")
    })
})
