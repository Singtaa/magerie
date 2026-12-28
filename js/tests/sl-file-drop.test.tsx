// A dropped .sl file makes a Shader node (SL stage 5c): real files on disk,
// magerie.injectFileDrop on the NodeGraph, ONE addNodes action. The node
// lands synced (its uniforms and textures are ports, a compile error shows on
// it), named for the file.

import React from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, fileDrop, expectElement, getText, settle } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { GraphNode } from "../src/graph-model"

const HAS_DROP = typeof magerie.injectFileDrop === "function"

const RIPPLE = "uniform float speed = 2;\ntexture2D src;\n\nfloat4 main() {\n    return tex2D(src, uv + sin(time * speed) * 0.01);\n}\n"
// Written on Windows: a byte-order mark and CRLF line ends.
const WARM = "﻿uniform float4 tint = #ff8040;\r\n\r\nfloat4 main() {\r\n    return tint;\r\n}\r\n"
const BROKEN = "float4 main() {\n    return float4(uv, 0.5;\n}\n"

// GLSL files go through the package's fromGLSL on the way in: Shadertoy's
// template (one note, which lands as a comment on top) and a WebGL fragment
// shader (no notes, so no comment block).
const SHADERTOY = "void mainImage( out vec4 fragColor, in vec2 fragCoord )\n{\n    vec2 uv = fragCoord/iResolution.xy;\n    fragColor = vec4(uv, 0.5 + 0.5*sin(iTime), 1.0);\n}\n"
const SHADERTOY_SL = "// Converted from GLSL; line numbers are the original's.\n// line 3: the uv line is dropped: fragCoord / resolution is the input uv, y up\n\nfloat4 main()\n{\n    float4 fragColor = float4(0.0);\n    fragColor = float4(uv, 0.5 + 0.5*sin(time), 1.0);\n    return fragColor;\n}\n"
const WEBGL = "precision mediump float;\nuniform vec3 u_color;\nvoid main() {\n    vec2 st = gl_FragCoord.xy / 512.0;\n    gl_FragColor = vec4(u_color * st.x, 1.0);\n}\n"
const WEBGL_SL = "uniform float3 u_color;\nfloat4 main() {\n    float4 fragColor = float4(0.0);\n    float2 st = fragCoord.xy / 512.0;\n    fragColor = float4(u_color * st.x, 1.0);\n    return fragColor;\n}\n"

let fixtureCounter = 0
function writeFixture(name: string, contents: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `sl-drop-${Date.now()}-${fixtureCounter++}`)
    magerie.fs.mkdir(dir)
    const path = magerie.fs.join(dir, name)
    const w = magerie.fs.writeFile(path, contents)
    if (!w.ok) throw new Error(`fixture write failed: ${w.error.message}`)
    return path
}

type AddNodes = Extract<NodeGraphAction, { type: "addNodes" }>
const addNodesOf = (log: NodeGraphAction[]): AddNodes | undefined => log.find((a): a is AddNodes => a.type === "addNodes")

function mountBoard(log: NodeGraphAction[]): void {
    mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} onAction={(a) => log.push(a)} />)
}

const params = (n: GraphNode) => n.params as { code: string; _error?: string }
const inputNames = (n: GraphNode) => (n.inputs ?? []).map(p => p.name)

describeIf(HAS_DROP, ".sl file drop makes a Shader node", () => {
    test("two .sl files make two synced Shader nodes in one action, named for their files", async () => {
        const log: NodeGraphAction[] = []
        mountBoard(log)
        const ripple = writeFixture("ripple.sl", RIPPLE)
        const warm = writeFixture("warm.sl", WARM)
        try {
            expect(fileDrop("node-graph", [ripple, warm])).toBe(true)
            await settle("addNodesOf(log) !== undefined", () => addNodesOf(log) !== undefined)
            const action = addNodesOf(log)!
            expect(action.label).toBe("Import 2 files")
            expect(action.nodes.length).toBe(2)
            const byLabel = new Map((action.nodes as GraphNode[]).map(n => [n.label, n]))

            const r = byLabel.get("ripple")!
            expect(r.type).toBe("sl")
            expect(params(r).code).toBe(RIPPLE)
            expect(params(r)._error ?? "").toBe("")
            // The uniform is a number input, the texture an image input.
            expect(inputNames(r)).toEqual(["speed", "src"])
            expect((r.inputs ?? []).map(p => p.type)).toEqual(["number", "image"])

            // The byte-order mark is gone; the CRLF source is kept as written
            // and compiles.
            const w = byLabel.get("warm")!
            expect(params(w).code).toBe(WARM.slice(1))
            expect(params(w)._error ?? "").toBe("")
            expect(inputNames(w)).toEqual(["tint"])
            expect((w.inputs ?? []).map(p => p.type)).toEqual(["color"])

            // Both are on the board. The drop scatter stacks a multi-file
            // drop, so the lower node is partly covered by design.
            expectElement(`node-${r.id}`).toHaveNonZeroSize()
            expectElement(`node-${w.id}`).toHaveNonZeroSize()
        } finally {
            magerie.fs.delete(ripple)
            magerie.fs.delete(warm)
        }
    })

    test(".glsl and .frag files make Shader nodes holding the converted code, named for their files", async () => {
        const log: NodeGraphAction[] = []
        mountBoard(log)
        const toy = writeFixture("plasma.glsl", SHADERTOY)
        const webgl = writeFixture("tint.frag", WEBGL)
        try {
            expect(fileDrop("node-graph", [toy, webgl])).toBe(true)
            await settle("addNodesOf(log) !== undefined", () => addNodesOf(log) !== undefined)
            const action = addNodesOf(log)!
            expect(action.nodes.length).toBe(2)
            const byLabel = new Map((action.nodes as GraphNode[]).map(n => [n.label, n]))
            const p = byLabel.get("plasma")!
            expect(p.type).toBe("sl")
            expect(params(p).code).toBe(SHADERTOY_SL)
            expect(params(p)._error ?? "").toBe("")
            const t = byLabel.get("tint")!
            expect(t.type).toBe("sl")
            expect(params(t).code).toBe(WEBGL_SL)
            expect(params(t)._error ?? "").toBe("")
            // The WebGL uniform is a port, as any uniform is.
            expect(inputNames(t)).toEqual(["u_color"])
        } finally {
            magerie.fs.delete(toy)
            magerie.fs.delete(webgl)
        }
    })

    test("a single drop's undo entry reads 'Import shader'", async () => {
        const log: NodeGraphAction[] = []
        mountBoard(log)
        const ripple = writeFixture("ripple.sl", RIPPLE)
        try {
            expect(fileDrop("node-graph", [ripple])).toBe(true)
            await settle("addNodesOf(log) !== undefined", () => addNodesOf(log) !== undefined)
            expect(addNodesOf(log)!.label).toBe("Import shader")
        } finally {
            magerie.fs.delete(ripple)
        }
    })

    test("a .sl that does not compile still makes the node, with its error showing", async () => {
        const log: NodeGraphAction[] = []
        mountBoard(log)
        const broken = writeFixture("broken.sl", BROKEN)
        try {
            expect(fileDrop("node-graph", [broken])).toBe(true)
            await settle("addNodesOf(log) !== undefined", () => addNodesOf(log) !== undefined)
            const node = addNodesOf(log)!.nodes[0] as GraphNode
            expect(node.type).toBe("sl")
            expect(params(node).code).toBe(BROKEN)
            expect((params(node)._error ?? "").startsWith("Line 2")).toBe(true)
            // The pill's error chip names the line.
            const chip = `sl-error-${node.id}`
            await settle(`the error chip ${chip}`, () => { expectElement(chip).toBeVisible(); return true })
            expect(getText(`sl-error-label-${node.id}`)).toBe("Line 2")
        } finally {
            magerie.fs.delete(broken)
        }
    })
})
