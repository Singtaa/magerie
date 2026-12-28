// @census nodes
// A node whose sizing kind is "body" is sized by its body's registration
// (registerNodeBody's `size`, #926 A10): one record per type, so a body and
// its floor can't drift apart. That gives up SIZERS' compile-time check, so
// this pins it at runtime from the app's boot path: every such definition has
// a registered size there, and it follows what the node holds.

import { describe, test, expect } from "./framework"
import { AppRoot } from "../src/app"
import { getNodeRegistry } from "../src/nodes"
import { calculateNodeMinSize } from "../src/node-graph"

describe("node body sizes (#926 A10)", () => {
    test("every body-sized definition has a size on the app's boot path", () => {
        expect(typeof AppRoot).toBe("function")
        const bodySized = getNodeRegistry().getAll().filter(def => def.capabilities?.sizing?.kind === "body")
        expect(bodySized.map(def => def.type)).toContain("videoTimeline")
        expect(bodySized.map(def => def.type)).toContain("brush")
        for (const def of bodySized) {
            const size = calculateNodeMinSize(def.type)
            expect(`${def.type}: ${size.width > 0 && size.height > 0}`).toBe(`${def.type}: true`)
        }
    })

    test("the Video Timeline's floor grows with its tracks", () => {
        const one = calculateNodeMinSize("videoTimeline", { tracks: [{ kind: "video", clips: [] }] })
        const five = calculateNodeMinSize("videoTimeline", { tracks: Array.from({ length: 5 }, () => ({ kind: "video", clips: [] })) })
        expect(one.height > 0).toBe(true)
        expect(five.height > one.height).toBe(true)
    })

    test("the Brush's floor follows its Simple or Advanced body", () => {
        const advanced = calculateNodeMinSize("brush", { uiMode: "advanced" })
        const simple = calculateNodeMinSize("brush", { uiMode: "simple" })
        expect(advanced.height > 0 && simple.height > 0).toBe(true)
        expect(advanced.height === simple.height).toBe(false)
    })
})
