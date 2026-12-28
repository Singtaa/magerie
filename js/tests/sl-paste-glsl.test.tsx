// Paste GLSL on a Shader node's right-click menu: the clipboard's GLSL (a
// Shadertoy or WebGL fragment shader) becomes the node's SL code, converted
// by the package's fromGLSL, as ONE code commit. What the conversion changed
// goes in as // comments at the top of the code; what still does not compile
// shows on the pill's error chip, like any other error. Driven through the
// app's own menu wrapper, with the board wired as the app wires it (actions
// through useGraphActions, the code sync on the node's "syncManifest").

import React, { useRef, useState } from "react"
import { View } from "magerie-react"
import {
    describe, describeIf, test, expect, mountTestHarness, flushAll, rightClick, click, getText, elementExists, advanceFrames, expectElement, auditLayout, screenshot,
} from "./framework"
import { createGraphNode, useGraphActions, syncCodeSourceNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import { ContextMenuProvider } from "../src/components"
import { SettingsProvider } from "../src/settings"
import { NodeGraphWithContextMenu } from "../src/app/testing"
import { slNodeReadsTime } from "../src/nodes/generators/sl/definition"
import { compileSL } from "../src/sl"
import { slKernel } from "../src/nodes/generators/sl"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

const START = "float4 main() {\n    return float4(uv, 0, 1);\n}\n"

// A shader in Shadertoy's form, as pasted.
const SHADERTOY = `void mainImage( out vec4 fragColor, in vec2 fragCoord )
{
    // Where this pixel is on the picture
    vec2 uv = fragCoord/iResolution.xy;

    // Slow stripes, warm at the left
    vec3 stripe = mix(vec3(0.9,0.4,0.1), vec3(0.1,0.3,0.8), uv.x) * fract(uv.y*6.0+iTime);

    // Solid
    fragColor = vec4(stripe,1.0);
}
`
// The package's conversion, with its one note as a comment on top.
const SHADERTOY_SL = `// Converted from GLSL; line numbers are the original's.
// line 4: the uv line is dropped: fragCoord / resolution is the input uv, y up

float4 main()
{
    float4 fragColor = float4(0.0);
    // Where this pixel is on the picture

    // Slow stripes, warm at the left
    float3 stripe = mix(float3(0.9,0.4,0.1), float3(0.1,0.3,0.8), uv.x) * fract(uv.y*6.0+time);

    // Solid
    fragColor = float4(stripe,1.0);
    return fragColor;
}
`

// Shadertoy's usual mat2 rotation: SL has no matrices, and the conversion
// (onejs-sl 0.1.9) turns it into rotate().
const ROTATE = `mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
void mainImage(out vec4 O, vec2 U) {
    vec2 p = (2.0 * U - iResolution.xy) / iResolution.y;
    p *= rot(iTime);
    float d = length(max(abs(p) - 0.4, 0.0));
    O = vec4(vec3(smoothstep(0.01, 0.0, d)), 1.0);
}
`
const ROTATE_SL = `// Converted from GLSL; line numbers are the original's.
// line 1: rot built a rotation matrix, and each use of it is rotate() now, so it is removed
// line 4: a mat2 rotation is rotate(p, angle) here, since there are no matrices; the angle's sign follows which side p was multiplied on

float4 main() {
    float4 O = float4(0.0);
    float2 p = (2.0 * fragCoord - resolution.xy) / resolution.y;
    p = rotate(p, time);
    float d = length(max(abs(p) - 0.4, 0.0));
    O = float4(float3(smoothstep(0.01, 0.0, d)), 1.0);
    return O;
}
`

// The Book of Shaders' first shader: its u_time and u_resolution are the
// node's own clock and size (onejs-sl 0.1.9), so it animates.
const BOOK = `#ifdef GL_ES
precision mediump float;
#endif

uniform vec2 u_resolution;
uniform float u_time;

void main() {
    vec2 st = gl_FragCoord.xy/u_resolution.xy;
    gl_FragColor = vec4(st.x, st.y, abs(sin(u_time)), 1.0);
}
`
const BOOK_SL = `// Converted from GLSL; line numbers are the original's.
// line 5: the uniform u_resolution is the input resolution, so its declaration is dropped
// line 6: the uniform u_time is the input time, so its declaration is dropped

// #ifdef GL_ES
// #endif

float4 main() {
    float4 fragColor = float4(0.0);
    float2 st = fragCoord.xy/resolution.xy;
    fragColor = float4(st.x, st.y, abs(sin(time)), 1.0);
    return fragColor;
}
`

// A mat2 that is not a rotation: nothing in SL to carry it to.
const SCALE = `void mainImage(out vec4 O, vec2 U) {
    vec2 p = U / iResolution.xy;
    mat2 m = mat2(2.0, 0.0, 0.0, 1.0);
    p = m * p;
    O = vec4(p, 0.0, 1.0);
}
`

function shaderGraph(): Graph {
    const n = createGraphNode({ type: "sl", x: 60, y: 60, id: "shader" })
    return { nodes: [{ ...n, width: 460, height: 180, params: { ...n.params, code: START } }], connections: [] } as unknown as Graph
}

/** The board as the app wires it: the node's code commits, and how many
 *  times the code sync has run. */
function mount(): { commits: string[]; syncs: number[]; undo: () => void } {
    const commits: string[] = []
    const syncs: number[] = []
    let undo = () => {}
    function Host() {
        const [initial] = useState(shaderGraph)
        const actions = useGraphActions(initial)
        const { graph, handleAction } = actions
        undo = actions.undo
        const graphRef = useRef(graph)
        graphRef.current = graph
        const onAction = (a: NodeGraphAction) => {
            if (a.type === "paramChange" && a.paramKey === "code" && !a.interim) commits.push(String(a.value))
            handleAction(a)
            if (a.type === "nodeButtonPress" && a.buttonKey === "syncManifest") {
                syncs.push(commits.length)
                const g = graphRef.current
                const result = syncCodeSourceNode(g.nodes, g.connections, a.nodeId)
                if (result.changed) handleAction({ type: "setGraph", graph: { nodes: result.nodes, connections: result.connections }, label: "Sync code directives", nonUndoable: true })
            }
        }
        return (
            <View testID="paste-root" style={{ width: 1000, height: 700 }}>
                <NodeGraphWithContextMenu initialGraph={graph} onAction={onAction} onRequestExport={() => {}} />
            </View>
        )
    }
    mountTestHarness(<SettingsProvider><ContextMenuProvider><Host /></ContextMenuProvider></SettingsProvider>)
    flushAll()
    return { commits, syncs, undo: () => undo() }
}

function openNodeMenu(): void {
    rightClick("node-title-shader")
    magerie.flushLayout()
    advanceFrames(2)
}

function menuLabels(): string[] {
    const seen: string[] = []
    for (let i = 0; i < 40; i++) {
        if (elementExists(`context-menu-item-${i}-label`)) seen.push(getText(`context-menu-item-${i}-label`))
    }
    return seen
}

function clickMenuItem(label: string): void {
    for (let i = 0; i < 40; i++) {
        if (!elementExists(`context-menu-item-${i}-label`)) continue
        if (getText(`context-menu-item-${i}-label`) === label) {
            click(`context-menu-item-${i}`)
            flushAll()
            return
        }
    }
    throw new Error(`no "${label}" in the menu; it holds: ${menuLabels().join(", ")}`)
}

async function settle(pred: () => boolean, tries = 60): Promise<boolean> {
    for (let i = 0; i < tries; i++) {
        flushAll()
        if (pred()) return true
        await new Promise(r => setTimeout(r, 10))
    }
    return pred()
}

describe("Paste GLSL on the Shader node's menu", () => {
    test("the item sits with the node's other source actions, after Save as .sl..., and the menu is laid out cleanly", () => {
        magerie.copyToClipboard(SHADERTOY)
        mount()
        openNodeMenu()
        expectElement("context-menu").toBeVisible()
        expectElement("context-menu").toBeInsideOf("paste-root")
        expect(auditLayout("context-menu").filter(i => i.severity === "error")).toHaveLength(0)
        screenshot("sl-paste-glsl-menu")
        const labels = menuLabels()
        const copyAt = labels.indexOf("Copy as .sl")
        expect(copyAt >= 0).toBe(true)
        expect(labels.slice(copyAt, copyAt + 3)).toEqual(["Copy as .sl", "Save as .sl...", "Paste GLSL"])
    })

    test("a Shadertoy shader becomes the node's code in one commit, its notes as comments on top, and it compiles", async () => {
        // The test binary's clipboard is process-local (#590).
        expect(magerie.clipboardIsProcessLocal?.() ?? false).toBe(true)
        magerie.copyToClipboard(SHADERTOY)
        const { commits, syncs, undo } = mount()
        openNodeMenu()
        clickMenuItem("Paste GLSL")
        expect(commits).toEqual([SHADERTOY_SL])
        // The editor shows it.
        expect(await settle(() => getText("sl-editor-shader") === SHADERTOY_SL)).toBe(true)
        // It compiles: once the code sync has run on the pasted code (the
        // chip is that sync's output), there is no error chip.
        expect(await settle(() => syncs.some(n => n === 1))).toBe(true)
        flushAll()
        expect(elementExists("sl-error-shader")).toBe(false)
        expect(commits.length).toBe(1)
        // One step to undo: the node's code before the paste comes back.
        undo()
        flushAll()
        expect(await settle(() => getText("sl-editor-shader") === START)).toBe(true)
    })

    test("a Shadertoy mat2 rotation becomes rotate(), with its notes on top, and compiles", async () => {
        magerie.copyToClipboard(ROTATE)
        const { commits, syncs } = mount()
        openNodeMenu()
        clickMenuItem("Paste GLSL")
        expect(commits).toEqual([ROTATE_SL])
        expect(await settle(() => syncs.some(n => n === 1))).toBe(true)
        flushAll()
        expect(elementExists("sl-error-shader")).toBe(false)
    })

    test("a Book of Shaders shader reads the node's clock and size, so it animates and keeps no uniform ports", async () => {
        magerie.copyToClipboard(BOOK)
        const { commits, syncs } = mount()
        openNodeMenu()
        clickMenuItem("Paste GLSL")
        expect(commits).toEqual([BOOK_SL])
        // It reads time, which is what makes a Shader node re-run on playback.
        expect(slNodeReadsTime({ code: commits[0] })).toBe(true)
        expect(commits[0].split("\n").some(line => line.startsWith("uniform"))).toBe(false)
        expect(await settle(() => syncs.some(n => n === 1))).toBe(true)
        flushAll()
        expect(elementExists("sl-error-shader")).toBe(false)
    })

    test("a paste that does not convert fully still lands, and what does not compile shows on the error chip", async () => {
        magerie.copyToClipboard(SCALE)
        const { commits } = mount()
        openNodeMenu()
        clickMenuItem("Paste GLSL")
        expect(commits.length).toBe(1)
        // The note points at rotate(); the mat2 line stays for the author.
        expect(commits[0].includes("a mat2 rotation is rotate(p, angle)")).toBe(true)
        expect(commits[0].includes("mat2 m = mat2(2.0, 0.0, 0.0, 1.0);")).toBe(true)
        expect(await settle(() => elementExists("sl-error-label-shader"))).toBe(true)
        // Line 7: the comment block (header, one note, a blank line) comes first.
        expect(getText("sl-error-label-shader")).toBe("Line 7")
    })

    test("with no text on the clipboard the item is there but does nothing", async () => {
        magerie.copyToClipboard("")
        const { commits } = mount()
        openNodeMenu()
        expect(menuLabels().includes("Paste GLSL")).toBe(true)
        screenshot("sl-paste-glsl-menu-empty-clipboard")
        clickMenuItem("Paste GLSL")
        await settle(() => false, 10)
        expect(commits).toEqual([])
        expect(getText("sl-editor-shader")).toBe(START)
    })
})

// Shadertoy's two commonest loops (onejs-sl 0.5.0 keeps int and break, and
// really loops): an fbm that sums octaves in a for, and a raymarch that
// breaks out on a hit. Both paste, compile and draw.
const FBM_LOOP = `float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
        v += a * vnoise(p);
        p *= 2.0;
        a *= 0.5;
    }
    return v;
}
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
    vec2 uv = fragCoord / iResolution.xy;
    float n = fbm(uv * 4.0 + iTime * 0.1);
    fragColor = vec4(vec3(n), 1.0);
}
`

const RAYMARCH_LOOP = `float map(vec3 p) { return length(p) - 1.0; }
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
    vec2 uv = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
    vec3 ro = vec3(0.0, 0.0, -3.0);
    vec3 rd = normalize(vec3(uv, 1.0));
    float t = 0.0;
    for (int i = 0; i < 100; i++) {
        vec3 p = ro + rd * t;
        float d = map(p);
        if (d < 0.001) break;
        t += d;
        if (t > 20.0) break;
    }
    vec3 col = t < 20.0 ? vec3(1.0 - t * 0.2) : vec3(0.0);
    fragColor = vec4(col, 1.0);
}
`

/** The red channel of a 64 x 64 draw of `code` through the Shader node's kernel, rows from the top. */
function drawRed(code: string): number[] {
    const compiled = compileSL(code)
    if (!compiled.ok) throw new Error(compiled.error.message)
    const built = slKernel(compiled.program)
    if (!built.ok) throw new Error(built.error)
    const gpu = createGPUContext()!
    const r = gpu.compileAndRunShader(built.kernel.forPlatform(), "", 64, 64, 0, 0, 0, 0, [], [])
    if (!r || !r.textureId) throw new Error(r?.error ?? "no result")
    const read = gpu.readbackTexture(r.textureId)
    gpu.releaseTexture(r.textureId)
    if (!read) throw new Error("no readback")
    return Array.from({ length: 64 * 64 }, (_, i) => read.data[i * 4])
}

async function pasteAndCompile(glsl: string): Promise<string> {
    magerie.copyToClipboard(glsl)
    const { commits, syncs } = mount()
    openNodeMenu()
    clickMenuItem("Paste GLSL")
    expect(commits.length).toBe(1)
    expect(await settle(() => syncs.some(n => n === 1))).toBe(true)
    flushAll()
    const chip = elementExists("sl-error-shader") ? getText("sl-error-shader") : "none"
    expect(`error chip: ${chip}`).toBe("error chip: none")
    return commits[0]
}

describeIf(isGPUAvailable(), "Paste GLSL: Shadertoy loops paste and draw", () => {
    test("an fbm loop pastes, compiles and draws noise, not a flat colour", async () => {
        const red = drawRed(await pasteAndCompile(FBM_LOOP))
        expect(Math.max(...red) - Math.min(...red) > 40).toBe(true)
    })

    test("a raymarch loop that breaks on a hit pastes, compiles and draws the sphere", async () => {
        const red = drawRed(await pasteAndCompile(RAYMARCH_LOOP))
        // The centre ray hits at t = 2 (1 - 0.4 = 0.6, lit); the corner misses (0).
        expect(`centre ${red[32 * 64 + 32] > 100 ? "lit" : "dark"}, corner ${red[0] === 0 ? "black" : "not black"}`).toBe("centre lit, corner black")
    })
})
