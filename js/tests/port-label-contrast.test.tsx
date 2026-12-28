// Port names in a node read at WCAG AA on the node body.
//
// Port names used the port's family colour as their text colour. Four family
// colours are under 4.5:1 on the #3c3c3c node body (image 4.34, video 4.05,
// material 4.17, any 4.34). A node of a type the build does not register
// renders with the generic node body (0f843774), and its image port name
// failed the layout audit. The names now use `portFamilyLabelColors`, the family colours lifted
// toward white just far enough; dots and wires keep the family colour.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, expectElement, mountTestHarness, flushAll, auditLayout, elementExists, getElement } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import { PORT_TYPE_VISUALS, portTypeColor, type Graph } from "../src/graph-model"
import { carbonTheme } from "../src/theme"

function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
    const la = luminance(a)
    const lb = luminance(b)
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

describe("port names: contrast on the node body", () => {
    const ng = carbonTheme.nodeGraph
    const grounds = [carbonTheme.colors.nodeBackground, carbonTheme.colors.imageNodeBackground]
    const dot = (type: string) => portTypeColor(ng.portFamilyColors, type)!
    const label = (type: string) => portTypeColor(ng.portFamilyLabelColors, type)!

    test("every port type's name colour is AA on every node ground", () => {
        const types = Object.keys(PORT_TYPE_VISUALS)
        expect(types.length > 8).toBe(true)
        for (const type of types) {
            for (const ground of grounds) {
                expect(contrast(label(type), ground) >= 4.5).toBe(true)
            }
        }
    })

    test("the four families under AA are lifted; the rest keep their colour", () => {
        // Liveness for the lift: these really are under AA as port colours.
        for (const type of ["image", "video", "imageArray", "material", "any"]) {
            expect(contrast(dot(type), carbonTheme.colors.nodeBackground) < 4.5).toBe(true)
            expect(label(type) !== dot(type)).toBe(true)
        }
        for (const type of ["number", "renderer2d", "signal"]) {
            expect(label(type)).toBe(dot(type))
        }
    })

    test("a port dot paints its family's theme colour (#926 A3)", () => {
        // Carbon's image family, the value the per-type map gave before the
        // theme kept families only.
        expect(dot("image")).toBe("#60a5fa")
        const blur = createGraphNode({ type: "blur", id: "blur", x: 40, y: 40 })
        magerie.setWindowSize(1000, 700)
        mountTestHarness(
            <View style={{ width: 1000, height: 700 }}>
                <NodeGraphWithProviders initialGraph={{ nodes: [blur], connections: [] }} />
            </View>,
        )
        flushAll()
        const out = blur.outputs.find(p => p.type === "image")!
        // The dot is drawn by a Path with a zero-size layout box; the port View
        // around it is the dot's size, so its centre is the dot's.
        const id = `port-blur-${out.id}`
        expect(elementExists(`${id}-shape-circle`)).toBe(true)
        magerie.forceRender(); flushAll()
        const r = getElement(id)!.getScreenRect()
        const p = magerie.readPixel(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2))
        expect(`${p?.r},${p?.g},${p?.b}`).toBe("96,165,250")
    })

    test("a node's image and material port names pass the audit on the board", () => {
        const blur = createGraphNode({ type: "blur", id: "blur", x: 40, y: 40 })
        const mix = createGraphNode({ type: "materialBlend", id: "mix", x: 400, y: 40 })
        const graph: Graph = { nodes: [blur, mix], connections: [] }
        magerie.setWindowSize(1000, 700)
        mountTestHarness(
            <View style={{ width: 1000, height: 700 }}>
                <NodeGraphWithProviders initialGraph={graph} />
            </View>,
        )
        flushAll()
        const labels = [...blur.inputs, ...blur.outputs, ...mix.inputs, ...mix.outputs]
            .filter(p => p.type === "image" || p.type === "material")
            .map(p => `port-label-${p.id}`)
            .filter(id => elementExists(id))
        // Liveness: both families are on the board as names.
        expect(labels.some(id => id.startsWith("port-label-blur"))).toBe(true)
        expect(labels.some(id => id.startsWith("port-label-mix"))).toBe(true)
        for (const id of labels) expectElement(id).toMeetWCAG("AA")
        const contrastErrors = auditLayout("node-graph").filter(i => i.severity === "error" && i.category === "contrast")
        expect(contrastErrors).toHaveLength(0)
    })
})
