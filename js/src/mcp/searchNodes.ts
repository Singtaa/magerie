// search_nodes: the node catalog filtered by words, a category and the
// port types a node takes or gives, each with its ports, its params (a
// select's values) and its buttons. Reads the registry only.

import { getNodeRegistry, NODE_FAMILIES } from "../nodes"
import type { MCPContext } from "./types"

/** A family id's label, as the Omni menu shows it. */
function familyLabel(family: string | undefined): string | undefined {
    return family ? NODE_FAMILIES.find(f => f.id === family)?.label : undefined
}

export const searchNodeCatalog: MCPContext["searchNodes"] = (query, category, inputType, outputType) => {
    const registry = getNodeRegistry()
    let nodes = registry.getAll()

    if (category) {
        nodes = nodes.filter(d => d.category === category)
    }
    if (inputType) {
        nodes = nodes.filter(d =>
            d.ports.inputs.some(p => p.type === inputType || p.type === "any")
        )
    }
    if (outputType) {
        nodes = nodes.filter(d =>
            d.ports.outputs.some(p => p.type === outputType || p.type === "any")
        )
    }
    if (query) {
        const q = query.toLowerCase()
        nodes = nodes.filter(d =>
            d.displayName.toLowerCase().includes(q) ||
            d.description.toLowerCase().includes(q) ||
            d.type.toLowerCase().includes(q) ||
            (familyLabel(d.family)?.toLowerCase().includes(q) ?? false)
        )
    }

    return nodes.map(d => {
        // Button params are reported under buttons, not parameters; an
        // agentSurface entry for one (its args, its completion) replaces the
        // bare row rather than listing the key twice.
        const surfaceButtons = d.agentSurface?.buttons ?? []
        const buttons = [
            ...surfaceButtons,
            ...Object.entries(d.parameters)
                .filter(([key, schema]) => schema.type === "button" && !surfaceButtons.some(b => b.key === key))
                .map(([key, schema]) => ({ key, label: schema.label, description: schema.description ?? "" })),
        ]
        const parameters = {
            ...(d.agentSurface?.params ?? {}),
            ...Object.fromEntries(
                Object.entries(d.parameters)
                    .filter(([, schema]) => schema.type !== "button")
                    .map(([key, schema]) => [
                        key,
                        {
                            type: schema.type, label: schema.label, description: schema.description, default: schema.default,
                            // The values setParams takes (paramGuard checks the same list).
                            ...(schema.type === "select" && !schema.resolveOptions
                                ? { options: schema.options.map(o => ({ value: o.value, label: o.label })) }
                                : {}),
                        },
                    ])
            ),
        }
        return {
            type: d.type,
            displayName: d.displayName,
            description: d.description,
            category: d.category,
            ...(d.family ? { family: familyLabel(d.family) } : {}),
            inputs: d.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
            outputs: d.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
            parameters,
            ...(buttons.length > 0 ? { buttons } : {}),
        }
    })
}
