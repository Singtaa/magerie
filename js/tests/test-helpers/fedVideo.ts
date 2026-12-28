// A filter fed a video (#1060), on a real engine: board nodes from the
// registry, wires as production spells them, a Video Proxy over a small
// written clip, and the probe pixel of a frame.

import { readTexture } from "../framework"
import { NativePipelineEngine } from "../../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../../src/pipeline"
import { getNodeRegistry } from "../../src/nodes"
import type { VideoCompositionDesc } from "../../src/video"
import { isWindowsPlatform } from "../../src/utils"
import { writeTestVideo, solidFrame } from "./testVideo"

/** The written clips' raster and rate; they last two seconds. */
export const FED_W = 64
export const FED_H = 48
export const FED_FPS = 8

/** A node of `type` with its definition's ports and default params. */
export function execNode(id: string, type: string, params: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

/** Prefixed port ids, as the board writes them. */
export const wire = (id: string, from: string, fromPort: string, to: string, toPort: string) =>
    ({ id, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` })

/** A Video Proxy named "proxy" over `path`, silent. */
export function proxyNode(path: string): ExecutableNode {
    return execNode("proxy", "videoProxy", {
        sourcePath: path, sourceGuid: "red-src", duration: 2, fps: FED_FPS, width: FED_W, height: FED_H,
        rotation: 0, hasAudio: false, codec: "avc1",
    })
}

async function testVideo(name: string, rgba: Uint8Array): Promise<string> {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-filters-on-video")
    magerie.fs.mkdir(dir, true)
    return writeTestVideo(magerie.fs.join(dir, `${name}-${Date.now()}.mp4`), rgba, { width: FED_W, height: FED_H, fps: FED_FPS, frames: 2 * FED_FPS })
}

export const redVideo = () => testVideo("red", solidFrame(FED_W, FED_H, [200, 0, 0]))

/** Red on the left half, green on the right. */
export function redGreenVideo(): Promise<string> {
    const rgba = solidFrame(FED_W, FED_H, [200, 0, 0])
    for (let y = 0; y < FED_H; y++) {
        for (let x = FED_W / 2; x < FED_W; x++) {
            const i = (y * FED_W + x) * 4
            rgba[i] = 0; rgba[i + 1] = 200
        }
    }
    return testVideo("red-green", rgba)
}

/** A real engine over the registry, run by the caller. */
export function newEngine(nodes: ExecutableNode[], connections: ReturnType<typeof wire>[]): NativePipelineEngine {
    const registry = getNodeRegistry()
    const resolver: NodeResolver = { getDefinition: (type) => registry.get(type) }
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
    engine.setGraph(nodes, connections)
    return engine
}

export function videoOut(engine: NativePipelineEngine, nodeId: string, portId: string): VideoCompositionDesc {
    const out = engine.getNodeOutput(nodeId, portId)
    if (!out || out.type !== "video") throw new Error(`${nodeId} ${portId} is ${out?.type ?? "missing"}, not a video`)
    return out.descriptor
}

/** The source paths `desc` plays. Compare these, not its JSON: a Windows
 *  path in JSON has its backslashes escaped, so a raw path never matches. */
export function sourcePaths(desc: VideoCompositionDesc | null | undefined): string[] {
    return (desc?.tracks ?? []).flatMap(t => t.clips.map(c => c.sourceRef.path))
}

/** Probe pixel as [r, g, b, a], at (20, 18) unless told: in the left half.
 *  A session's texture is BGRA on the Mac; a pipeline texture or a decoded
 *  frame is RGBA on both. */
export function pixelOf(textureId: string, session = false, x = 20): [number, number, number, number] {
    const p = readTexture(textureId).at(x, 18)
    const bgra = session && !isWindowsPlatform()
    return [bgra ? p.b : p.r, p.g, bgra ? p.r : p.b, p.a]
}
