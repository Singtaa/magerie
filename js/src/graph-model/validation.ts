// Port type compatibility, connection rules and cycle detection.

import type { PortType, PortIdentifier, Connection, ConnectionValidation } from "./types"

// Port Type Compatibility

/**
 * COMPATIBLE_TYPES[source]: every type it connects to, exact or coerced.
 *
 * Coercion rules:
 * - color <-> vector4 (interchangeable: r=x, g=y, b=z, a=w)
 * - number -> vector2/3/4 (broadcast to all components)
 * - number -> color (broadcast to r,g,b, a=1)
 * - vector2 -> vector3/4 (pad with 0, w=1)
 * - vector3 -> vector4 (pad w=1)
 * - vector4 -> vector3 -> vector2 (trim extra components)
 * - vector3 -> number, vector2 -> number, vector4 -> number (take first component)
 * - color -> number (take r component)
 */
const COMPATIBLE_TYPES: Record<PortType, Set<PortType>> = {
    image:      new Set(["image"]),
    imageArray: new Set(["imageArray"]),
    number:     new Set(["number", "vector2", "vector3", "vector4", "color"]),
    vector2:    new Set(["vector2", "vector3", "vector4", "color", "number"]),
    vector3:    new Set(["vector3", "vector4", "color", "vector2", "number"]),
    vector4:    new Set(["vector4", "color", "vector3", "vector2", "number"]),
    color:      new Set(["color", "vector4", "vector3", "vector2", "number"]),
    text:       new Set(["text"]),
    video:      new Set(["video"]),
    renderer2d: new Set(["renderer2d"]),
    material:   new Set(["material"]),
    // `signal` is isolated ON PURPOSE: collapsing a function of time to a
    // number needs a sampling TIME, and the only place a coercion could pick
    // one is the native param merge (MergeParamDrivingInputs, PipelineDrivenParams.cpp),
    // which parses numbers only and has no clock. So a signal on an
    // `in-param-*` port is refused and the user reaches for Sample Signal,
    // which names its time. See docs/signal-design.md.
    signal:     new Set(["signal"]),
    // A mesh snapshot (docs/design/3d-mesh.md section 6): nothing converts
    // to or from geometry.
    mesh:       new Set(["mesh"]),
    // A Skeleton node's Character, its rig and the meshes wired into it
    // (docs/design/3d-skeleton-wiring.md). It goes into a Scene's Object
    // input (one object) and nowhere else a mesh goes: that is the Scene's
    // `takesCharacter` capability, read by portTakesType, not this table
    // (port review B5). A mesh never becomes one.
    skeleton:   new Set(["skeleton"]),
    // An Effect node's effect (docs/design/effect-node.md 2): into a Scene's
    // Object input, by the same `takesCharacter` capability, and nowhere else
    // a mesh goes. Nothing becomes one.
    effect:     new Set(["effect"]),
    // A line's points (a Route into a Path node): nothing converts to one.
    path:       new Set(["path"]),
    // A Spreadsheet's cells (into a Chart): nothing converts to them, and a
    // table is not a number or a text.
    table:      new Set(["table"]),
    any:        new Set(), // arePortTypesCompatible short-circuits it
}

export function arePortTypesCompatible(a: PortType, b: PortType): boolean {
    if (a === "any" || b === "any") return true
    if (a === b) return true
    return COMPATIBLE_TYPES[a]?.has(b) ?? false
}

/**
 * False for exact matches and "any".
 */
export function needsCoercion(sourceType: PortType, targetType: PortType): boolean {
    if (sourceType === "any" || targetType === "any") return false
    if (sourceType === targetType) return false
    return arePortTypesCompatible(sourceType, targetType)
}

// Connection Validation

/**
 * An input takes at most one connection, so a valid result may name one to
 * replace. Port types are checked separately: identifiers don't carry them.
 */
export function canConnect(
    source: PortIdentifier,
    target: PortIdentifier,
    existingConnections: Connection[]
): ConnectionValidation {
    if (source.nodeId === target.nodeId) {
        return { valid: false, reason: "Cannot connect to same node" }
    }

    if (source.isOutput === target.isOutput) {
        return { valid: false, reason: "Must connect output to input" }
    }

    const fromNodeId = source.isOutput ? source.nodeId : target.nodeId
    const fromPortId = source.isOutput ? source.portId : target.portId
    const toNodeId = source.isOutput ? target.nodeId : source.nodeId
    const toPortId = source.isOutput ? target.portId : source.portId

    const duplicate = existingConnections.some(
        c => c.fromNodeId === fromNodeId &&
             c.fromPortId === fromPortId &&
             c.toNodeId === toNodeId &&
             c.toPortId === toPortId
    )
    if (duplicate) {
        return { valid: false, reason: "Connection already exists" }
    }

    const existingToInput = existingConnections.find(
        c => c.toNodeId === toNodeId && c.toPortId === toPortId
    )

    return {
        valid: true,
        replacesConnectionId: existingToInput?.id,
    }
}

// Cycle Detection

/**
 * True when `toNodeId` already reaches `fromNodeId` (or they are the same
 * node), the same answer as native GraphCore::WouldCreateCycle. It walks
 * upstream from the SOURCE: walking from the target asks the wrong question,
 * letting real cycles in and refusing wires that skip past a node.
 */
export function wouldCreateCycle(
    fromNodeId: string,
    toNodeId: string,
    existingConnections: Connection[],
): boolean {
    const incomingEdges = new Map<string, string[]>()
    for (const conn of existingConnections) {
        const existing = incomingEdges.get(conn.toNodeId) ?? []
        existing.push(conn.fromNodeId)
        incomingEdges.set(conn.toNodeId, existing)
    }

    const visited = new Set<string>()
    const stack = [fromNodeId]

    while (stack.length > 0) {
        const current = stack.pop()!
        if (current === toNodeId) {
            return true
        }
        if (visited.has(current)) {
            continue
        }
        visited.add(current)

        const incoming = incomingEdges.get(current) ?? []
        stack.push(...incoming)
    }

    return false
}
