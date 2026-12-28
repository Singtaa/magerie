// expect messages and getters, test-helpers (audit H4, L4, M9, M13): a failure
// names the check and shows the value; a pass never builds a message.

import React from "react"
import { View, Text, TextInput } from "magerie-react"
import {
    describe, test, expect, expectRejects, mountTestHarness, getText, getTextElement, getTextInputElement, findText, repoPath,
} from "./framework"
import { testGraph, actionLog, asGPUHandle, asCPUHandle } from "./test-helpers"

function failure(fn: () => void): string {
    try { fn() } catch (e) { return (e as Error).message }
    throw new Error("the assertion passed")
}

describe("expect: labels and messages", () => {
    test("a label leads the message, through .not too", () => {
        expect(failure(() => expect(false, "the save landed").toBe(true))).toBe("the save landed: Expected false to be true")
        expect(failure(() => expect(3, "the count").not.toBe(3))).toBe("the count: Expected 3 not to be 3")
    })

    test("values read as themselves: NaN, a Map, a Set, undefined", () => {
        expect(failure(() => expect(NaN).toBe(1))).toBe("Expected NaN to be 1")
        expect(failure(() => expect(new Map([["a", 1]])).toBeNull())).toBe(`Expected Map {"a" => 1} to be null`)
        expect(failure(() => expect(new Set([2])).toBeFalsy())).toBe("Expected Set {2} to be falsy")
        expect(failure(() => expect(undefined).toBeDefined())).toBe("Expected undefined to be defined")
    })

    test("a passing assertion on a BigInt or a circular value does not throw", () => {
        const circular: Record<string, unknown> = { name: "loop" }
        circular.self = circular
        expect(10n).toBe(10n)
        expect(circular).toBe(circular)
        expect(circular).toMatchObject({ name: "loop" })
        expect(circular).toBeTruthy()
    })

    test("a long value is capped", () => {
        const message = failure(() => expect("x".repeat(5000)).toBe("y"))
        expect(message.length, "message length").toBeLessThan(700)
        expect(message).toContain("(5002 chars)")
    })

    test("toBe: NaN is NaN, and 0 is still -0", () => {
        expect(NaN).toBe(NaN)
        expect(0).toBe(-0)
    })

    test("toBeWithin", () => {
        expect(0.30000000000000004).toBeWithin(0.3, 1e-9)
        expect(failure(() => expect(3.2).toBeWithin(3, 0.1))).toBe("Expected 3.2 to be within 0.1 of 3 (diff: 0.20000000000000018)")
        expect(failure(() => expect(3.05, "the gap").not.toBeWithin(3, 0.1))).toContain("the gap: Expected 3.05 not to be within 0.1 of 3")
    })

    test("toMatch, with a string or a pattern", () => {
        expect("settle timed out").toMatch("timed out")
        expect("settle timed out").toMatch(/^settle/)
        expect(failure(() => expect("abc").toMatch(/z/))).toBe(`Expected "abc" to match /z/`)
        expect(failure(() => expect(42 as unknown as string).toMatch("4"))).toBe("Expected 42 to match \"4\"")
    })

    test("toContain and toHaveLength show what they saw", () => {
        expect(failure(() => expect([1, 2]).toContain(3))).toBe("Expected [1, 2] to contain 3")
        expect(failure(() => expect(["a"]).toHaveLength(2))).toBe(`Expected length 1 to be 2: ["a"]`)
    })
})

describe("expectRejects", () => {
    test("returns the rejection, matched by a string or a pattern", async () => {
        const error = await expectRejects(Promise.reject(new Error("disk full")), /full/)
        expect(error.message).toBe("disk full")
        await expectRejects(Promise.reject(new Error("disk full")), "disk")
    })

    test("fails on a promise that resolves, or a rejection that does not match", async () => {
        const resolved = await expectRejects(expectRejects(Promise.resolve(7), undefined, "the open"))
        expect(resolved.message).toBe("the open: Expected the promise to reject, it resolved with 7")
        const wrong = await expectRejects(expectRejects(Promise.reject(new Error("timeout")), /full/))
        expect(wrong.message).toBe(`Expected the rejection to match /full/, got "timeout"`)
    })
})

describe("getText and the typed text getters", () => {
    function Harness() {
        return (
            <View testID="get-text-box">
                <Text testID="get-text-label">Copy</Text>
                <TextInput testID="get-text-input" value="Typed" onChangeText={() => {}} style={{ width: 120, height: 24 }} />
            </View>
        )
    }

    test("getText reads a Text and a TextInput, and says so for an element with no text", () => {
        mountTestHarness(<Harness />)
        expect(getText("get-text-label")).toBe("Copy")
        expect(getText("get-text-input")).toBe("Typed")
        expect(failure(() => getText("get-text-box"))).toBe(`getText("get-text-box"): the element has no text (only Text and TextInput do)`)
    })

    test("getTextElement and getTextInputElement check the element's kind", () => {
        mountTestHarness(<Harness />)
        expect(getTextElement("get-text-label").getText()).toBe("Copy")
        expect(getTextInputElement("get-text-input").getCursorPosition(), "a cursor read on the input").toBeGreaterThanOrEqual(0)
        expect(failure(() => getTextElement("get-text-box"))).toBe(`getTextElement("get-text-box"): the element has no text (only Text and TextInput do)`)
        expect(failure(() => getTextInputElement("get-text-label"))).toBe(`getTextInputElement("get-text-label"): the element is not a TextInput`)
    })

    test("findText is null for a testID nothing has, and still refuses a non-text element", () => {
        mountTestHarness(<Harness />)
        expect(findText("get-text-label")).toBe("Copy")
        expect(findText("get-text-absent")).toBeNull()
        expect(failure(() => findText("get-text-box"))).toBe(`findText("get-text-box"): the element has no text (only Text and TextInput do)`)
    })
})

describe("test-helpers: testGraph", () => {
    test("builds registry nodes and prefixed connections", () => {
        const graph = testGraph()
            .node("img", "image", { params: { width: 64, height: 64 } })
            .node("blur", "blur")
            .connect("img.out-image", "blur.in-image")
            .build()
        expect(graph.nodes.map(n => n.id)).toEqual(["img", "blur"])
        expect(graph.nodes[0].params?.width).toBe(64)
        expect(graph.nodes[1].x, "the second node sits right of the first").toBeGreaterThan(graph.nodes[0].x)
        expect(graph.connections).toEqual([{
            id: "img:img-out-image->blur:blur-in-image",
            fromNodeId: "img", fromPortId: "img-out-image", toNodeId: "blur", toPortId: "blur-in-image",
        }])
    })

    test("a port the node lacks, a missing node and a second id all throw", () => {
        const g = testGraph().node("img", "image").node("blur", "blur")
        expect(failure(() => g.connect("img.out-imag", "blur.in-image"))).toContain(`image "img" has no output "out-imag" (its outputs: `)
        expect(failure(() => g.connect("img.out-image", "nope.in-image"))).toBe(`testGraph: no node "nope" (have img, blur)`)
        expect(failure(() => g.connect("img", "blur.in-image"))).toBe(`testGraph: "img" is not "<node>.<port>"`)
        expect(failure(() => g.node("img", "image"))).toBe(`testGraph: node "img" twice`)
    })
})

describe("test-helpers: asGPUHandle / asCPUHandle", () => {
    const gpu = { id: "h1", width: 4, height: 2, refCount: 1, isGPU: true as const, textureId: "tex_7" }
    const cpu = { id: "h2", width: 4, height: 2, refCount: 1, isGPU: false as const, data: new Uint8Array(32) }

    test("narrow, or name the kind they got", () => {
        expect(asGPUHandle(gpu).textureId).toBe("tex_7")
        expect(asCPUHandle(cpu).data.length).toBe(32)
        expect(failure(() => asGPUHandle(cpu, "blur's output"))).toBe("asGPUHandle: blur's output is a CPU handle (4x2), not a GPU texture")
        expect(failure(() => asCPUHandle(gpu))).toBe("asCPUHandle: the image is a GPU texture (tex_7), not CPU pixels")
        expect(failure(() => asGPUHandle(undefined))).toBe("asGPUHandle: the image has no handle (undefined)")
    })
})

describe("actionLog and repoPath", () => {
    type Action = { type: "select"; id: string } | { type: "close"; id: string } | { type: "add" }

    test("actionLog.push is bound, and ofType narrows", () => {
        const log = actionLog<Action>()
        const onAction = log.push
        onAction({ type: "select", id: "a" })
        onAction({ type: "add" })
        onAction({ type: "select", id: "b" })
        expect(log.ofType("select").map(a => a.id)).toEqual(["a", "b"])
        expect(log.ofType("close")).toEqual([])
        expect(log.all).toHaveLength(3)
        log.clear()
        expect(log.all).toHaveLength(0)
    })

    test("repoPath reaches a tracked file", () => {
        expect(magerie.fs.exists(repoPath("js/tests/framework/settle.ts"))).toBe(true)
    })
})
