// Node type -> body component, and its size when the definition's sizing is
// { kind: "body" }: one record per type, so a body and its size can't drift
// apart (#926 A10). The built-ins are the table in nodeBodies.ts and the
// domains it registers; unregistered kinds draw the generic <Node>.

import type React from "react"
import { getNodeRegistry } from "../nodes"
import type { NodeCapabilities, NodeDefinition } from "../nodes"
import type { NodeBodyProps } from "./graphNodeSlotCtx"
import type { NodeBodyComponent, NodeBodyRegistration, NodeBodySizer } from "./types"

const bodiesByType = new Map<string, NodeBodyComponent>()
const sizesByType = new Map<string, NodeBodySizer>()
const bodiesByCapability: Array<{ capability: keyof NodeCapabilities; body: NodeBodyComponent }> = []

function isRegistration(r: NodeBodyComponent | NodeBodyRegistration): r is NodeBodyRegistration {
    return typeof r === "object" && r !== null && "body" in r
}

/** Throws on a second registration for a type. */
export function registerNodeBody(type: string, registration: NodeBodyComponent | NodeBodyRegistration): void {
    if (bodiesByType.has(type)) throw new Error(`registerNodeBody: "${type}" already has a body`)
    // A memo() or forwardRef() body is an object, not a function: tell a
    // registration record by its own `body` key.
    const record: NodeBodyRegistration = isRegistration(registration) ? registration : { body: registration }
    bodiesByType.set(type, record.body)
    if (record.size) sizesByType.set(type, record.size)
}

/** The size a "body"-sized node's registration carries, if any. */
export function getNodeBodySize(type: string): NodeBodySizer | undefined {
    return sizesByType.get(type)
}

export function _unregisterNodeBodyForTests(type: string): void {
    bodiesByType.delete(type)
    sizesByType.delete(type)
}

/** Body for every definition with `capability` set; a type's own registration wins. */
export function registerCapabilityNodeBody(capability: keyof NodeCapabilities, body: NodeBodyComponent): void {
    bodiesByCapability.push({ capability, body })
}

export function getNodeBody(type: string): NodeBodyComponent | undefined {
    const own = bodiesByType.get(type)
    if (own) return own
    if (bodiesByCapability.length === 0) return undefined
    const capabilities = getNodeRegistry().get(type)?.capabilities
    if (!capabilities) return undefined
    return bodiesByCapability.find(b => capabilities[b.capability])?.body
}

export function hasNodeBody(type: string): boolean {
    return getNodeBody(type) !== undefined
}

