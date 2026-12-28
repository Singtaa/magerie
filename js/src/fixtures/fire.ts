// The board half of the play.onejs.com fire example
// (JSModules/onejs-play/examples/fire/index.tsx), node for node, so the code and
// the board match on camera. The OneJS program (onejs-play):
//
//   const shape  = sdf("egg", { h: 0.6, r: 0.17, rTop: 0.02, bulge: 0.7, y: 0 }).blur(40)
//   const fade   = gradient(["#ffffff", "#000000"], "up").pow(0.68)
//   const mask   = shape.multiply(fade)
//   const body   = noise({ type: "turbulence", seed: 1, octaves: 3, scale: [0.5, 0.3], scroll: [0, -0.7] })
//   const detail = noise({ type: "turbulence", seed: 2, octaves: 3, scale: [0.9, 0.5], scroll: [0, -1.1] })
//   const heat   = body.multiply(detail).multiply(2).multiply(mask)
//   heat.threshold(0, 0.2).ramp(embers)
//
// The Noise node's "turbulence" is OneJS's crease field (summed |simplex|
// octaves, Noise2D.cginc onejsTurbulence) at the same octaves, lacunarity and
// gain. Both sample p = uv * scale with uv in 0..1, so the scales carry over
// as-is: 0.5 x 0.3 is half a lattice cell across the canvas, one hot body with
// a few licks rather than a crease mesh.
//
// Time nodes drive both Noise offsets so the flame scrolls on the board. OneJS
// scrolls in noise units (p = uv * scale + scroll * t), while the Noise node
// offsets uv BEFORE scaling, so speed = scroll / scaleY.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"

const SIZE = 512

// The OneJS ember ramp. GradientStop has no per-stop alpha, and OneJS's alpha
// runs 0 -> 1 over 0..0.2 of the heat window: so one more Levels (inputWhite
// 0.2) feeds an Alpha Merge, and the dark foot goes transparent instead of
// flooding the canvas. The hard edge at 0.2-0.24 carries the look: a thin dark
// red rim, a flat yellow body, a white core past 0.75.
const EMBERS = [
    { position: 0,    color: "#400000" },
    { position: 0.2,  color: "#800000" },
    { position: 0.24, color: "#ffd800" },
    { position: 0.7,  color: "#ffd800" },
    { position: 0.75, color: "#ffffff" },
]

function buildFire(): DocumentGraph {
    const g = new FixtureBuilder()

    // scaleLock off: features stretch vertically into rising tongues.
    const body = g.addNode({
        type: "noise", x: 0, y: 0, label: "Body",
        params: {
            type: "turbulence", seed: 1, octaves: 3,
            scaleLock: false, scale: 0.5, scaleY: 0.3,
            width: SIZE, height: SIZE,
        },
    })
    const detail = g.addNode({
        type: "noise", x: 0, y: 360, label: "Detail",
        params: {
            type: "turbulence", seed: 2, octaves: 3,
            scaleLock: false, scale: 0.9, scaleY: 0.5,
            width: SIZE, height: SIZE,
        },
    })
    const timeBody = g.addNode({ type: "time", x: -320, y: 60, label: "Scroll Body", params: { speed: -0.7 / 0.3 } })
    const timeDetail = g.addNode({ type: "time", x: -320, y: 420, label: "Scroll Detail", params: { speed: -1.1 / 0.5 } })
    g.connect(timeBody, "out-value", body, "in-param-offsetY")
    g.connect(timeDetail, "out-value", detail, "in-param-offsetY")

    // A Blend, so flipping Mode to Normal @ ~45% shows the .lerp cross-fade
    // variant with one dropdown.
    const combine = g.addNode({
        type: "blend", x: 380, y: 180, label: "Combine (multiply)",
        params: { mode: "multiply", opacity: 1 },
    })
    g.connect(body, "out-image", combine, "in-a")
    g.connect(detail, "out-image", combine, "in-b")

    const egg = g.addNode({
        type: "sdfShape", x: 0, y: 760, label: "Flame Body",
        params: {
            shape: "egg", size: 1.35,
            eggHeight: 0.6, eggBottomRadius: 0.17, eggTopRadius: 0.02, eggBulge: 0.7,
            offsetY: 0,
            width: SIZE, height: SIZE,
        },
    })
    const blur = g.addNode({ type: "blur", x: 340, y: 760, label: "Soften", params: { radius: 40 } })
    g.connect(egg, "out-image", blur, "in-image")

    // Angle 270 puts white at the bottom: OneJS's "up".
    const fade = g.addNode({
        type: "gradient", x: 340, y: 1060, label: "Fade To Tip",
        params: {
            type: "linear", angle: 270,
            colors: [{ position: 0, color: "#ffffff" }, { position: 1, color: "#000000" }],
            width: SIZE, height: SIZE,
        },
    })
    // .pow(0.68): Levels applies pow(x, 1/gamma), so gamma is 1 / 0.68.
    const fadeCurve = g.addNode({
        type: "levels", x: 680, y: 1060, label: "Fade Curve",
        params: { inputBlack: 0, inputWhite: 1, gamma: 1.47, outputBlack: 0, outputWhite: 1 },
    })
    g.connect(fade, "out-image", fadeCurve, "in-image")
    const mask = g.addNode({
        type: "blend", x: 680, y: 900, label: "Mask",
        params: { mode: "multiply", opacity: 1 },
    })
    g.connect(blur, "out-image", mask, "in-a")
    g.connect(fadeCurve, "out-image", mask, "in-b")

    const heat = g.addNode({
        type: "blend", x: 720, y: 360, label: "Heat",
        params: { mode: "multiply", opacity: 1 },
    })
    g.connect(combine, "out-image", heat, "in-a")
    g.connect(mask, "out-image", heat, "in-b")

    // .multiply(2).threshold(0, 0.2): a OneJS threshold is Levels without a
    // gamma, and the x2 gain folds into the white point: inputWhite 0.1.
    const thr = g.addNode({
        type: "levels", x: 1040, y: 360, label: "Heat Window",
        params: { inputBlack: 0, inputWhite: 0.1, gamma: 1, outputBlack: 0, outputWhite: 1 },
    })
    g.connect(heat, "out-image", thr, "in-image")

    const ramp = g.addNode({
        type: "gradientMap", x: 1360, y: 360, label: "Embers",
        params: { colors: EMBERS, alphaFromInput: "off" },
    })
    g.connect(thr, "out-image", ramp, "in-image")
    const emberAlpha = g.addNode({
        type: "levels", x: 1360, y: 660, label: "Ember Alpha",
        params: { inputBlack: 0, inputWhite: 0.2, gamma: 1, outputBlack: 0, outputWhite: 1 },
    })
    g.connect(thr, "out-image", emberAlpha, "in-image")
    const keyed = g.addNode({
        type: "alphaMerge", x: 1700, y: 560, label: "Keyed Embers",
        params: { alphaChannel: "luma" },
    })
    g.connect(ramp, "out-image", keyed, "in-rgb")
    g.connect(emberAlpha, "out-image", keyed, "in-alpha")

    // On white the keyed flame reads pale; the site's near-black ground is what
    // makes the reds read as fire. The keyed ramp stays on the board to show.
    const matte = g.addNode({
        type: "solidColor", x: 1360, y: 40, label: "Matte",
        params: { color: "#07070a", width: SIZE, height: SIZE },
    })
    const composite = g.addNode({
        type: "blend", x: 2040, y: 300, label: "On Matte",
        params: { mode: "normal", opacity: 1 },
    })
    g.connect(matte, "out-image", composite, "in-a")
    g.connect(keyed, "out-image", composite, "in-b")

    return g.build()
}

export const fireSpec: FixtureSpec = {
    name: "Fire",
    description: "Tutorial fire: two scrolling Turbulence noise fields multiplied together (Blend, flip to Normal for the cross-fade variant), masked by a blurred egg x an up gradient, thresholded, run through an ember Gradient Map and keyed by the ramp's foot alpha. Mirrors the approved play.onejs.com fx fire (multiply) example.",
    outputPath: "fixtures/fire.mage",
    build: buildFire,
}
