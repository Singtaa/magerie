// Node Definition Tests
// Tests for processing node definitions: structure, defaults, ports, parameters, and execution

import { describe, test, expect } from "./framework"

import { getNodeRegistry, noiseNode, blurNode } from "../src/nodes"
import type { NodeDefinition } from "../src/nodes"
import type { PortType } from "../src/graph-model"
import { PORT_TYPE_VISUALS } from "../src/graph-model"

// Import individual node definitions for direct testing
import { gradientNode } from "../src/nodes/generators/gradient"
import { solidColorNode } from "../src/nodes/generators/solidColor"
import { sdfShapeNode } from "../src/nodes/generators/sdfShape"
import { mathNode } from "../src/nodes/generators/math"
import { remapNode } from "../src/nodes/generators/remap"
import { smoothNode } from "../src/nodes/generators/smooth"
import { timeNode } from "../src/nodes/generators/time"
import { colorAdjustNode } from "../src/nodes/filters/colorAdjust"
import { levelsNode } from "../src/nodes/filters/levels"
import { sharpenNode } from "../src/nodes/filters/sharpen"
import { transformNode } from "../src/nodes/filters/transform"
import { invertNode } from "../src/nodes/filters/invert"
import { thresholdNode } from "../src/nodes/filters/threshold"
import { cropNode } from "../src/nodes/filters/crop"
import { channelSplitNode } from "../src/nodes/filters/channelSplit"
import { channelMergeNode } from "../src/nodes/filters/channelMerge"
import { gradientMapNode } from "../src/nodes/filters/gradientMap"
import { warpNode } from "../src/nodes/filters/warp"
import { tileNode } from "../src/nodes/filters/tile"
import { hslAdjustNode } from "../src/nodes/filters/hslAdjust"
import { blendNode } from "../src/nodes/blend/blend"
import { maskNode } from "../src/nodes/blend/mask"
import { imageNode } from "../src/nodes/io/image"
import { exportNode } from "../src/nodes/io/export"
import { dropShadowNode } from "../src/nodes/filters/dropShadow"

// Valid Port Types (from graph-model/types.ts)

// Derived from PORT_TYPE_VISUALS rather than hand-listed. The hand-list went
// stale twice: it never gained imageArray / renderer2d / material, and only
// stopped passing when #587 put a material port on a node this suite audits.
// PORT_TYPE_VISUALS is `Record<PortType, ...>`, so TypeScript makes it
// impossible for a new port type to be added without appearing here.
const VALID_PORT_TYPES: PortType[] = Object.keys(PORT_TYPE_VISUALS) as PortType[]

// All Node Definitions

const ALL_NODES: NodeDefinition[] = [
    noiseNode,
    gradientNode,
    solidColorNode,
    sdfShapeNode,
    mathNode,
    remapNode,
    smoothNode,
    timeNode,
    blurNode,
    colorAdjustNode,
    levelsNode,
    sharpenNode,
    transformNode,
    invertNode,
    thresholdNode,
    cropNode,
    channelSplitNode,
    channelMergeNode,
    gradientMapNode,
    warpNode,
    tileNode,
    hslAdjustNode,
    blendNode,
    maskNode,
    imageNode,
    exportNode,
    dropShadowNode,
]

// Definition Structure Tests (all nodes)

describe("node definitions - structure", () => {
    for (const node of ALL_NODES) {
        describe(node.type, () => {
            test("has required fields", () => {
                expect(typeof node.type).toBe("string")
                expect(node.type.length).toBeGreaterThan(0)
                expect(typeof node.displayName).toBe("string")
                expect(node.displayName.length).toBeGreaterThan(0)
                expect(typeof node.description).toBe("string")
                expect(node.description.length).toBeGreaterThan(0)
                expect(typeof node.category).toBe("string")
                expect(typeof node.execute).toBe("function")
                expect(typeof node.getDefaultParams).toBe("function")
            })

            test("has valid category", () => {
                const validCategories = ["INPUT", "GENERATORS", "FILTERS", "BLEND", "OUTPUT"]
                expect(validCategories).toContain(node.category)
            })

            test("has valid port definitions", () => {
                expect(node.ports).toBeDefined()
                expect(Array.isArray(node.ports.inputs)).toBe(true)
                expect(Array.isArray(node.ports.outputs)).toBe(true)

                for (const port of node.ports.inputs) {
                    expect(typeof port.id).toBe("string")
                    expect(port.id.length).toBeGreaterThan(0)
                    expect(typeof port.name).toBe("string")
                    expect(port.name.length).toBeGreaterThan(0)
                    expect(VALID_PORT_TYPES).toContain(port.type)
                }

                for (const port of node.ports.outputs) {
                    expect(typeof port.id).toBe("string")
                    expect(port.id.length).toBeGreaterThan(0)
                    expect(typeof port.name).toBe("string")
                    expect(port.name.length).toBeGreaterThan(0)
                    expect(VALID_PORT_TYPES).toContain(port.type)
                }
            })

            test("has valid parameter definitions", () => {
                expect(node.parameters).toBeDefined()
                expect(typeof node.parameters).toBe("object")

                const validParamTypes = [
                    "number", "slider", "select", "color", "text", "checkbox", "image", "stepped", "button", "gradient"
                ]

                for (const [key, param] of Object.entries(node.parameters)) {
                    expect(typeof key).toBe("string")
                    expect(key.length).toBeGreaterThan(0)
                    expect(validParamTypes).toContain(param.type)
                    expect(typeof param.label).toBe("string")
                    expect(param.label.length).toBeGreaterThan(0)
                }
            })

            test("port IDs are unique within inputs and outputs", () => {
                const inputIds = node.ports.inputs.map(p => p.id)
                const outputIds = node.ports.outputs.map(p => p.id)
                expect(new Set(inputIds).size).toBe(inputIds.length)
                expect(new Set(outputIds).size).toBe(outputIds.length)
            })

            test("parameter keys are unique", () => {
                const keys = Object.keys(node.parameters)
                expect(new Set(keys).size).toBe(keys.length)
            })
        })
    }
})

// Default Params Tests (all nodes)

describe("node definitions - default params", () => {
    for (const node of ALL_NODES) {
        describe(node.type, () => {
            test("getDefaultParams returns an object", () => {
                const defaults = node.getDefaultParams()
                expect(defaults).toBeDefined()
                expect(typeof defaults).toBe("object")
            })

            // Schema default vs getDefaultParams equality, per key, over every
            // registered node: node-default-params.test.tsx.

            test("slider/number defaults are within valid range", () => {
                const defaults = node.getDefaultParams() as Record<string, unknown>
                const outOfRange: string[] = []
                for (const [key, param] of Object.entries(node.parameters)) {
                    const range = param.type === "slider" ? param
                        : param.type === "number" && param.min !== undefined && param.max !== undefined ? { min: param.min, max: param.max }
                        : null
                    const value = defaults[key]
                    if (!range || typeof value !== "number") continue
                    if (value < range.min || value > range.max) outOfRange.push(`${key}=${value} not in [${range.min}, ${range.max}]`)
                }
                expect(outOfRange).toEqual([])
            })

            test("select defaults match one of the options", () => {
                const defaults = node.getDefaultParams() as Record<string, unknown>
                const invalid: string[] = []
                for (const [key, param] of Object.entries(node.parameters)) {
                    const value = defaults[key]
                    if (param.type !== "select" || value === undefined) continue
                    if (!param.options.some(o => o.value === value)) invalid.push(`${key}=${String(value)}`)
                }
                expect(invalid).toEqual([])
            })
        })
    }
})

// Registry Integration Tests

describe("node definitions - registry integration", () => {
    test("all node definitions are registered", () => {
        const registry = getNodeRegistry()
        for (const node of ALL_NODES) {
            expect(registry.has(node.type as any)).toBe(true)
        }
    })

    test("registry definitions match imported definitions", () => {
        const registry = getNodeRegistry()
        for (const node of ALL_NODES) {
            const registered = registry.get(node.type as any)
            expect(registered).toBeDefined()
            expect(registered?.type).toBe(node.type)
            expect(registered?.displayName).toBe(node.displayName)
            expect(registered?.category).toBe(node.category)
        }
    })

    test("category filters return correct nodes", () => {
        const registry = getNodeRegistry()

        const generators = registry.getByCategory("GENERATORS")
        const filters = registry.getByCategory("FILTERS")
        const blendNodes = registry.getByCategory("BLEND")
        const ioNodes = registry.getByCategory("INPUT")
        const outputNodes = registry.getByCategory("OUTPUT")

        // Generator nodes
        expect(generators.some(n => n.type === "noise")).toBe(true)
        expect(generators.some(n => n.type === "gradient")).toBe(true)
        expect(generators.some(n => n.type === "solidColor")).toBe(true)
        expect(generators.some(n => n.type === "sdfShape")).toBe(true)
        expect(generators.some(n => n.type === "math")).toBe(true)
        expect(generators.some(n => n.type === "remap")).toBe(true)
        expect(generators.some(n => n.type === "smooth")).toBe(true)
        expect(generators.some(n => n.type === "time")).toBe(true)

        // Filter nodes
        expect(filters.some(n => n.type === "blur")).toBe(true)
        expect(filters.some(n => n.type === "colorAdjust")).toBe(true)
        expect(filters.some(n => n.type === "levels")).toBe(true)
        expect(filters.some(n => n.type === "sharpen")).toBe(true)
        expect(filters.some(n => n.type === "transform")).toBe(true)
        expect(filters.some(n => n.type === "invert")).toBe(true)
        expect(filters.some(n => n.type === "threshold")).toBe(true)
        expect(filters.some(n => n.type === "crop")).toBe(true)

        // Blend nodes
        expect(blendNodes.some(n => n.type === "blend")).toBe(true)
        expect(blendNodes.some(n => n.type === "multiBlend")).toBe(true)
        expect(blendNodes.some(n => n.type === "mask")).toBe(true)

        // IO nodes
        expect(ioNodes.some(n => n.type === "image")).toBe(true)

        // Output nodes
        expect(outputNodes.some(n => n.type === "export")).toBe(true)
    })
})


// Port alignWithParam Tests

describe("node definitions - port alignment", () => {
    test("noise node has parameter-aligned input ports", () => {
        const alignedPorts = noiseNode.ports.inputs.filter(p => p.alignWithParam)
        expect(alignedPorts.length).toBe(3)

        const alignedParams = alignedPorts.map(p => p.alignWithParam)
        expect(alignedParams).toContain("offsetX")
        expect(alignedParams).toContain("offsetY")
        expect(alignedParams).toContain("scale")
    })

    test("sdfShape node has parameter-aligned input ports", () => {
        const alignedPorts = sdfShapeNode.ports.inputs.filter(p => p.alignWithParam)
        expect(alignedPorts.length).toBe(4)

        const alignedParams = alignedPorts.map(p => p.alignWithParam)
        expect(alignedParams).toContain("rotation")
        expect(alignedParams).toContain("size")
        expect(alignedParams).toContain("offsetX")
        expect(alignedParams).toContain("offsetY")
    })

    test("aligned port params exist in parameter definitions", () => {
        for (const node of ALL_NODES) {
            const alignedPorts = node.ports.inputs.filter(p => p.alignWithParam)
            for (const port of alignedPorts) {
                const paramKeys = Object.keys(node.parameters)
                expect(paramKeys).toContain(port.alignWithParam)
            }
        }
    })
})

// Parameter visibleWhen Tests

describe("node definitions - conditional parameters", () => {
    test("sdfShape has conditional shape-specific parameters", () => {
        const conditionalParams = Object.entries(sdfShapeNode.parameters)
            .filter(([_, param]) => param.visibleWhen !== undefined)

        expect(conditionalParams.length).toBeGreaterThan(0)

        // Each conditional param should reference a valid param (visibleWhen
        // may be a single condition or an AND-array)
        for (const [_, param] of conditionalParams) {
            if (param.visibleWhen) {
                const conds = Array.isArray(param.visibleWhen) ? param.visibleWhen : [param.visibleWhen]
                for (const cond of conds) {
                    const refParam = sdfShapeNode.parameters[cond.param]
                    expect(refParam).toBeDefined()
                    // The referenced param should be a select
                    expect(refParam.type).toBe("select")
                }
            }
        }
    })

    test("rowWith references exist in parameter definitions", () => {
        let rowWiths = 0
        const dangling: string[] = []
        for (const node of ALL_NODES) {
            for (const [key, param] of Object.entries(node.parameters)) {
                const rowWith = (param as { rowWith?: string }).rowWith
                if (!rowWith) continue
                rowWiths++
                if (!(rowWith in node.parameters)) dangling.push(`${node.type}.${key} -> ${rowWith}`)
            }
        }
        expect(rowWiths).toBeGreaterThan(0)
        expect(dangling).toEqual([])
    })
})
