// Registry-aware node-type helpers. They reach `nodes/registry` through a
// runtime `require()` so document/'s static module graph does not depend on
// nodes/.

import type { NodeCategory, NodeType, NodeParamsMap } from "../node-types"

// So `../document` imports of node types keep working.
export * from "../node-types"

type RegistryLike = { get: (type: string) => { displayName: string; category: NodeCategory; getDefaultParams: () => unknown } | undefined }
let _registry: RegistryLike | null = null

declare function require(module: string): unknown

function getRegistry(): RegistryLike {
    if (!_registry) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const mod = require("../nodes/registry") as { getNodeRegistry: () => RegistryLike }
        _registry = mod.getNodeRegistry()
    }
    return _registry!
}

export function getDefaultParams<T extends NodeType>(type: T): NodeParamsMap[T] {
    const def = getRegistry().get(type)
    if (def) {
        return def.getDefaultParams() as NodeParamsMap[T]
    }
    console.warn(`getDefaultParams: No definition for node type "${type}"`)
    return {} as NodeParamsMap[T]
}

export function getDisplayName(type: NodeType): string {
    const def = getRegistry().get(type)
    return def?.displayName ?? type
}

export function getCategory(type: NodeType): NodeCategory {
    const def = getRegistry().get(type)
    return def?.category ?? "FILTERS"
}
