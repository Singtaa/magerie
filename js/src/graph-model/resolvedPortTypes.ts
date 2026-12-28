// The type a port carries once the wires are counted (#1060). A node that
// follows its input (an image filter) takes a video on any image input, and
// while one is fed a video its image ports carry video: Levels on footage
// is footage. Every other port carries what it declares. Derived from the
// wires, never stored. Native GraphCore::CanConnect resolves the same rule.

import type { PortType, PortTaker, WireRules } from "./types"
import { arePortTypesCompatible } from "./validation"
import { isSamePortId } from "./ports"

export interface TypedNode {
    id: string
    type: string
    label?: string
    inputs: ReadonlyArray<{ id: string; type: PortType }>
    outputs: ReadonlyArray<{ id: string; type: PortType }>
}

export interface TypedWire {
    id?: string
    fromNodeId: string
    fromPortId: string
    toNodeId: string
    toPortId: string
}

/** Whether nodes of this type follow their input (nodes' `followsInput`). */
export type FollowsInput = (nodeType: string) => boolean

/** Whether a port declared `target` takes a `source` wire. An image port on
 *  a node that follows its input also takes a video; a mesh port on a node
 *  that takes a Character, a Skeleton's or an Effect node's effect. */
export function portTakesType(source: PortType, target: PortType, taker: PortTaker): boolean {
    return arePortTypesCompatible(source, target)
        || (taker.follows && target === "image" && source === "video")
        || (taker.takesCharacter && target === "mesh" && (source === "skeleton" || source === "effect"))
}

/** The PortTaker of a node type, from the rules. */
export function portTakerOf(rules: WireRules, nodeType: string): PortTaker {
    return { follows: rules.follows(nodeType), takesCharacter: rules.takesCharacter(nodeType) }
}

/** The followers fed a video through an image input, directly or through
 *  other followers. */
export function videoFedNodeIds(
    nodes: ReadonlyArray<TypedNode>,
    wires: ReadonlyArray<TypedWire>,
    follows: FollowsInput,
): Set<string> {
    const byId = new Map(nodes.map(n => [n.id, n]))
    const into = new Map<string, TypedWire[]>()
    for (const w of wires) {
        const list = into.get(w.toNodeId)
        if (list) list.push(w)
        else into.set(w.toNodeId, [w])
    }
    const memo = new Map<string, boolean>()
    const fed = (id: string): boolean => {
        const known = memo.get(id)
        if (known !== undefined) return known
        memo.set(id, false)   // a cycle (never on a valid board) reads as not fed
        const node = byId.get(id)
        let result = false
        if (node && follows(node.type)) {
            for (const w of into.get(id) ?? []) {
                if (portOf(node.inputs, id, w.toPortId)?.type !== "image") continue
                const source = byId.get(w.fromNodeId)
                if (source && outputType(source, w.fromPortId, fed) === "video") { result = true; break }
            }
        }
        memo.set(id, result)
        return result
    }
    const out = new Set<string>()
    for (const n of nodes) if (fed(n.id)) out.add(n.id)
    return out
}

/** The type `portId` carries, given the fed followers (`videoFedNodeIds`).
 *  A fed follower's image OUTPUTS carry video; an input keeps its declared
 *  type and takes a video through `portTakesType` (an image beside a video
 *  is still an image). */
export function resolvedPortType(node: TypedNode, portId: string, isOutput: boolean, videoFed: ReadonlySet<string>): PortType | undefined {
    const declared = portOf(isOutput ? node.outputs : node.inputs, node.id, portId)?.type
    return isOutput && declared === "image" && videoFed.has(node.id) ? "video" : declared
}

/** What a port of each type carries, in a sentence ("can't take a video"). */
const PORT_TYPE_NOUNS: Record<PortType, string> = {
    image: "an image", imageArray: "frames", number: "a number", vector2: "a vector", vector3: "a vector", vector4: "a vector",
    color: "a color", text: "text", video: "a video", renderer2d: "a 2D scene", material: "a material", signal: "a signal", mesh: "a mesh", skeleton: "a skeleton", effect: "an effect", path: "a path", table: "a table", any: "anything",
}

/** Why `wire` can't go in, or null, as the board says it at a refused drop:
 *  "Image can't take a video", or, when a follower it flips fails a wire
 *  below, that wire's two ends ("Levels feeds Image, which can't take a
 *  video"). It replaces
 *  whatever feeds its input; every follower whose type that flips is checked
 *  against its own wires, so a video can't reach a consumer that only takes
 *  images (and an image can't reach one that only takes video). A drag asks
 *  it per candidate port, so it takes the board's `videoFedNodeIds` once
 *  (`fedBefore`). */
export function wireTypeError(
    nodes: ReadonlyArray<TypedNode>,
    wires: ReadonlyArray<TypedWire>,
    wire: TypedWire,
    rules: WireRules,
    fedBefore: ReadonlySet<string> = videoFedNodeIds(nodes, wires, rules.follows),
): string | null {
    const { own, breaks } = wireTypeCheck(nodes, wires, wire, rules, fedBefore)
    return own ?? breaks[0]?.reason ?? null
}

/** wireTypeError, split: `own` refuses the wire itself; `breaks` are the
 *  wires below a follower it flips that would then carry a type their taker
 *  can't take, each with its sentence. A board drop takes a wire whose only
 *  errors are breaks and unplugs them in the same undo step; an agent's wire
 *  is refused (wireTypeError). */
export function wireTypeCheck<W extends TypedWire>(
    nodes: ReadonlyArray<TypedNode>,
    wires: ReadonlyArray<W>,
    wire: TypedWire,
    rules: WireRules,
    fedBefore: ReadonlySet<string> = videoFedNodeIds(nodes, wires, rules.follows),
): { own: string | null; breaks: Array<{ wire: W; reason: string }> } {
    const follows = rules.follows
    const byId = new Map(nodes.map(n => [n.id, n]))
    const target = byId.get(wire.toNodeId)
    const source = byId.get(wire.fromNodeId)
    if (!target || !source) return { own: "missing node", breaks: [] }
    const kept = wires.filter(w => !(w.toNodeId === wire.toNodeId && isSamePortId(w.toNodeId, w.toPortId, wire.toPortId)))
    const after: TypedWire[] = [...kept, wire]
    // Only a follower's image input can flip a type.
    const flips = follows(target.type) && portOf(target.inputs, target.id, wire.toPortId)?.type === "image"
    const fedAfter = flips ? videoFedNodeIds(nodes, after, follows) : fedBefore
    const check = (w: TypedWire, below: boolean): string | null => {
        const from = byId.get(w.fromNodeId)
        const to = byId.get(w.toNodeId)
        if (!from || !to) return null
        const s = resolvedPortType(from, w.fromPortId, true, fedAfter)
        const t = resolvedPortType(to, w.toPortId, false, fedAfter)
        if (!s || !t || portTakesType(s, t, portTakerOf(rules, to.type))) return null
        const noun = PORT_TYPE_NOUNS[s] ?? s
        const taker = to.label || to.type
        // A Skeleton goes into a Scene: a node that refuses one says why.
        if (!below && s === "skeleton" && t === "mesh") {
            return rules.characterRefusal(to.type) ?? `${taker} takes a Mesh, not a Skeleton. Wire the Skeleton's Mesh output here, or the Skeleton into a Scene.`
        }
        return below ? `${from.label || from.type} feeds ${taker}, which can't take ${noun}` : `${taker} can't take ${noun}`
    }
    const own = check(wire, false)
    const breaks: Array<{ wire: W; reason: string }> = []
    if (own || fedAfter === fedBefore) return { own, breaks }
    for (const w of kept) {
        if (fedBefore.has(w.fromNodeId) === fedAfter.has(w.fromNodeId)) continue
        const reason = check(w, true)
        if (reason) breaks.push({ wire: w, reason })
    }
    return { own: null, breaks }
}

function portOf<P extends { id: string }>(ports: ReadonlyArray<P>, nodeId: string, portId: string): P | undefined {
    return ports.find(p => isSamePortId(nodeId, p.id, portId))
}

function outputType(node: TypedNode, portId: string, fed: (id: string) => boolean): PortType | undefined {
    const declared = portOf(node.outputs, node.id, portId)?.type
    return declared === "image" && fed(node.id) ? "video" : declared
}
