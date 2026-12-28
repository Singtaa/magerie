// The `signal` port type (docs/signal-design.md): isolation, the codec, the
// native shadow, and the port-drag defaults.
//
// The load-bearing claim here is the REFUSAL: a signal dropped on an
// `in-param-*` port must not connect, because the native merge seam that folds
// those wires into paramsJson parses numbers and has no clock to sample a
// channel at. It falls out of the type isolation rather than from a special
// case, which is exactly why it needs a test - nothing else would notice if
// someone later added `signal` to the numeric family.

import { describe, test, expect } from "./framework"
import { arePortTypesCompatible, needsCoercion, PORT_TYPES, PORT_TYPE_VISUALS } from "../src/graph-model"
import { coerceOutput } from "../src/pipeline"
import { translateNativeOutputToNodeOutput, encodeNodeOutputToNative } from "../src/pipeline/nativeOutputCodec"
import { PORT_TYPE_DEFAULTS, PORT_TYPE_SOURCE_DEFAULTS } from "../src/nodes"
import { getNodeRegistry } from "../src/nodes"
import { makeChannel } from "../src/signal"
import type { NodeOutput } from "../src/pipeline/types"

describe("signal port type: identity", () => {
    test("registered in the runtime list with its own family", () => {
        expect(PORT_TYPES.includes("signal")).toBe(true)
        expect(PORT_TYPE_VISUALS.signal.family).toBe("signal")
        // Its own family rather than numeric: a shared colour is a promise the
        // wire will connect, and this one will not.
        expect(PORT_TYPE_VISUALS.signal.family).not.toBe(PORT_TYPE_VISUALS.number.family)
    })
})

describe("signal port type: isolation", () => {
    test("connects to itself and to any, and to nothing else", () => {
        expect(arePortTypesCompatible("signal", "signal")).toBe(true)
        expect(arePortTypesCompatible("signal", "any")).toBe(true)
        expect(arePortTypesCompatible("any", "signal")).toBe(true)
        for (const t of PORT_TYPES) {
            if (t === "signal" || t === "any") continue
            expect(arePortTypesCompatible("signal", t)).toBe(false)
            expect(arePortTypesCompatible(t, "signal")).toBe(false)
        }
        expect(needsCoercion("signal", "signal")).toBe(false)
    })

    test("a signal cannot reach an in-param-* port, because those are numbers", () => {
        // The synthesized param-driving ports are declared `number` (see
        // withAnimatableParamPorts in nodes/registry.ts). Assert BOTH halves:
        // the port really is a number, and number/signal really do not connect.
        const blur = getNodeRegistry().get("blur")!
        const paramPorts = blur.ports.inputs.filter(p => p.id.startsWith("in-param-"))
        expect(paramPorts.length > 0).toBe(true)
        for (const p of paramPorts) {
            expect(p.type).toBe("number")
            expect(arePortTypesCompatible("signal", p.type)).toBe(false)
        }
    })

    test("coerceOutput refuses a signal for every other type, and passes it through for `any`", () => {
        const sig: NodeOutput = { type: "signal", channel: makeChannel([0, 1], 1) }
        expect(coerceOutput(sig, "any")).toBe(sig)
        expect(coerceOutput(sig, "signal")).toBe(sig)
        for (const t of PORT_TYPES) {
            if (t === "signal" || t === "any") continue
            expect(coerceOutput(sig, t)).toBe(null)
        }
        // And nothing coerces INTO a signal either.
        expect(coerceOutput({ type: "number", value: 1 }, "signal")).toBe(null)
    })
})

describe("signal port type: native transport", () => {
    test("a channel round-trips through valueJson byte-for-byte", () => {
        const channel = makeChannel([0, 0.25, 1], 30, 2.5)
        const encoded = encodeNodeOutputToNative({ portId: "out-signal", output: { type: "signal", channel } })
        expect(encoded.length).toBe(1)
        expect(encoded[0].textureId).toBe("")
        expect(encoded[0].valueJson.length > 0).toBe(true)

        const decoded = translateNativeOutputToNodeOutput(encoded[0], "signal")
        expect(decoded.type).toBe("signal")
        if (decoded.type !== "signal") throw new Error("not a signal")
        expect(decoded.channel).toEqual(channel)
    })

    test("an absent payload decodes to empty, a malformed one to an error", () => {
        expect(translateNativeOutputToNodeOutput({ portId: "p", textureId: "", valueJson: "", byteSize: 0 }, "signal").type).toBe("empty")
        const bad = translateNativeOutputToNodeOutput({ portId: "p", textureId: "", valueJson: "{not json", byteSize: 0 }, "signal")
        expect(bad.type).toBe("error")
    })

    test("the byteSize is nonzero, so the cache can budget a channel", () => {
        const encoded = encodeNodeOutputToNative({
            portId: "out-signal",
            output: { type: "signal", channel: makeChannel(new Array(600).fill(0.5), 30) },
        })
        expect(encoded[0].byteSize > 0).toBe(true)
    })
})

describe("signal port type: port-drag defaults", () => {
    test("dragging a signal OUTPUT into space offers Sample Signal", () => {
        const d = PORT_TYPE_DEFAULTS.signal
        expect(d?.nodeType).toBe("sampleSignal")
        const def = getNodeRegistry().get(d!.nodeType)!
        expect(def.ports.inputs.some(p => p.id === d!.inputPortId && p.type === "signal")).toBe(true)
    })

})

describe("signal port type: the signal source default", () => {
    test("dragging a signal INPUT into space offers Audio Level, which says what to feed it", () => {
        // Dragging back out of a signal input gave something that read as a
        // Time node; the answer the feature exists for is "the narrator's
        // voice".
        const d = PORT_TYPE_SOURCE_DEFAULTS.signal
        expect(d?.nodeType).toBe("audioLevel")
        const def = getNodeRegistry().get(d!.nodeType)!
        expect(def.ports.outputs.some(p => p.id === d!.outputPortId && p.type === "signal")).toBe(true)
        // It arrives needing an audio file, so it has to SAY so on its body -
        // otherwise it emits an empty channel and looks like a working node
        // doing nothing.
        expect((def.bodyHint ?? "").length > 0).toBe(true)
    })
})
