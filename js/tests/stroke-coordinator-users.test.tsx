// #770 P3: the stroke coordinator's other users run the native engine.
//
// usePainting is held to the goldens by the dab-stream oracle. The other four
// users of the coordinator (the brush auto-preview, the headless fixture
// painter, stampPathStroke and the calibration wizard's pad) build theirs with
// createStrokeCoordinator too, so the native engine runs them by default and
// the JS one only when the switch says so (MAGERIE_STROKE_ENGINE=js).
//
// Each test drives one user twice with the same input, the JS coordinator and
// then the native one, under the dab-stream tap: the two streams must agree
// word for word. Liveness: the stream has dabs, and only the native run went
// through magerie.stroke.Coordinator (its beginStroke counted).

import React from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, getElement, pointerSequence } from "./framework"
import { setNativeStrokeCoordinator, hasNativeStrokeCoordinator, setStrokeIdSource, createDefaultBrushDefinition, NATIVE_STROKE_ENGINE_DEFAULT } from "../src/brush"
import type { BrushGPU, BrushSettings } from "../src/brush"
import { brushDefinitionToSettings } from "../src/brush-library"
import { generateAutoPreview } from "../src/node-graph"
import { stampPathStroke } from "../src/node-graph/stampPathStroke"
import { HeadlessPainter, headlessPainterAvailable } from "../src/fixtures/headlessPainter"
import { PressureScratchCanvas } from "../src/app"
import { isGPUAvailable } from "../src/pipeline"
import type { VectorPath } from "../src/graph-model"
import { tapOn, tapOff, countOp, firstDivergence, TapOp } from "./test-helpers"

const INK = { r: 0.1, g: 0.2, b: 0.7 }
/** The shipped default brush with a 150 ms end taper: the width catch-up runs
 *  on every user that enables it. */
const TAPERED: BrushSettings = {
    ...brushDefinitionToSettings(createDefaultBrushDefinition(), 12, INK, 1),
    taperEndLength: 1, taperSize: 0.8, taperTip: 0.1,
}

interface Ab { js: Uint32Array; native: Uint32Array; nativeBegins: [number, number] }

/** Run `drive` under the tap with the JS coordinator, then the native one.
 *  Stroke ids come from the test, so both runs seed the same Rng. */
function ab(label: string, drive: () => void): Ab {
    const proto = magerie.stroke!.Coordinator.prototype as unknown as { beginStroke: (...args: unknown[]) => unknown }
    const original = proto.beginStroke
    let begins = 0
    proto.beginStroke = function (this: unknown, ...args: unknown[]) {
        begins++
        return original.apply(this, args)
    }
    const streams: Uint32Array[] = []
    const counts: number[] = []
    try {
        for (const native of [false, true]) {
            setNativeStrokeCoordinator(native)
            let n = 0
            setStrokeIdSource(() => `${label}#${++n}`)
            begins = 0
            tapOn()
            let tapping = true
            try {
                drive()
                tapping = false
                streams.push(tapOff())
            } finally {
                if (tapping) tapOff()
            }
            counts.push(begins)
        }
    } finally {
        proto.beginStroke = original
        setStrokeIdSource(null)
        setNativeStrokeCoordinator(NATIVE_STROKE_ENGINE_DEFAULT)
    }
    return { js: streams[0], native: streams[1], nativeBegins: [counts[0], counts[1]] }
}

function expectSameStream(r: Ab, minDabs: number): void {
    expect(countOp(r.js, TapOp.Dab)).toBeGreaterThan(minDabs)
    expect(r.nativeBegins[0]).toBe(0)
    expect(r.nativeBegins[1]).toBeGreaterThan(0)
    expect(firstDivergence(r.js, r.native)).toBe(null)
    expect(r.native.length).toBe(r.js.length)
}

describeIf(isGPUAvailable() && hasNativeStrokeCoordinator(), "stroke coordinator users (#770 P3): JS and native agree", () => {
    test("the brush auto-preview: the default path and a recorded tilted path", () => {
        const gpu = magerie.gpu as unknown as BrushGPU
        const recorded = Array.from({ length: 40 }, (_, i) => ({
            x: 0.1 + 0.8 * (i / 39), y: 0.5 + 0.3 * Math.sin(i * 0.3),
            pressure: 0.3 + 0.6 * Math.abs(Math.sin(i * 0.2)), t: 1000 + i * 7, tiltX: 0.2, tiltY: -0.1,
        }))
        const textures: string[] = []
        const r = ab("preview", () => {
            for (const path of [undefined, recorded]) {
                const tex = generateAutoPreview(gpu, 256, 96, TAPERED, path, undefined, "preview-stroke")
                if (tex) textures.push(tex)
            }
        })
        for (const t of textures) magerie.gpu?.releaseTexture(t)
        expect(textures.length).toBe(4)
        expect(countOp(r.js, TapOp.RenderDabs)).toBe(2)
        expectSameStream(r, 40)
    })

    test("the headless fixture painter: two shipped brushes on one layer", () => {
        expect(headlessPainterAvailable()).toBe(true)
        const pts = (y: number) => Array.from({ length: 30 }, (_, i) => ({ x: 20 + i * 7, y: y + 12 * Math.sin(i * 0.4), pressure: 0.4 + 0.5 * (i / 29) }))
        const r = ab("painter", () => {
            new HeadlessPainter().paintLayers(256, 128, [{
                id: "layer-p3", name: "P3", base: "#ffffff",
                strokes: [
                    { brush: "mal-paint-brush", color: "#336699", size: 10, points: pts(40) },
                    { brush: "mal-pencil-brush", color: "#993333", size: 6, points: pts(90) },
                ],
            }])
        })
        expect(countOp(r.js, TapOp.RenderDabs)).toBe(2)
        expectSameStream(r, 20)
    })

    test("stampPathStroke: a curved open path baked onto a layer", () => {
        const gpu = magerie.gpu!
        const path: VectorPath = {
            id: "curve",
            anchors: [
                { x: 10, y: 50, inDx: 0, inDy: 0, outDx: 30, outDy: -40 },
                { x: 110, y: 50, inDx: -30, inDy: 40, outDx: 0, outDy: 0 },
            ],
            closed: false,
            style: { fill: "none", stroke: "#ffffff", strokeWidth: 2 },
        }
        const r = ab("stamp", () => {
            const base = gpu.createBlankTexture(128, 128, 0, 0, 0, 0)!
            const res = stampPathStroke({
                path, brushSettings: TAPERED, node: { x: 0, y: 0, width: 128, height: 128 },
                canvasW: 128, canvasH: 128, baseLayerTextureId: base,
                pressureCurve: [{ x: 0, y: 0.2 }, { x: 0.5, y: 1 }, { x: 1, y: 0.3 }],
            })
            expect(res).not.toBe(null)
            res?.release()
            if (gpu.hasTexture(base)) gpu.releaseTexture(base)
        })
        expectSameStream(r, 20)
    })

    test("the calibration pad: a pen stroke with device timestamps", () => {
        const r = ab("pad", () => {
            mountTestHarness(<PressureScratchCanvas width={320} height={160} />)
            flushAll()
            const rect = (getElement("pressure-scratch-canvas") as unknown as { getScreenRect(): { x: number; y: number; width: number; height: number } }).getScreenRect()
            const y = rect.y + rect.height / 2
            const pen = (i: number, pressure: number) => ({ pressure, tiltX: 0.2, timestamp: 50 + i * 0.004 })
            pointerSequence([{ type: "down", x: rect.x + 20, y, ...pen(0, 0.3) }], { flush: "none" })
            for (let i = 1; i < 40; i++) {
                pointerSequence([{ type: "move", x: rect.x + 20 + i * 6, y: y + 20 * Math.sin(i * 0.25), ...pen(i, 0.3 + 0.6 * (i / 39)) }], { flush: "none" })
            }
            pointerSequence([{ type: "up", x: rect.x + 20 + 39 * 6, y, ...pen(40, 0) }])
        })
        expectSameStream(r, 20)
    })
})
