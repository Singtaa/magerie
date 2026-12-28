// Built-in Simple-mode brush categories.
//
// Charcoal / Ink / Paint recipes seed from the matching built-in library
// presets (js/src/brush-library/defaults.ts); the Phase 2 categories (Pencil /
// Marker / Watercolor / Airbrush / Spray) are authored against the bundled
// shape assets. Macro-owned params take `apply(defaultValue)` on top of the
// recipe, so the chip-click baseline is recipe + macro defaults together.
//
// Curves are validated by js/tests/brush-simple-recipes.test.tsx: every
// category x macro extreme must render a non-blank auto-preview, and the same
// test writes a contact-sheet PNG for human review of the look.
//
// Shape assets are the bundled app assets, same paths the library presets
// use (resolved by resolveShapeTextureForNative at paint/preview time; the
// resolver probes CWD-relative + bundleResourceDir candidates, so the same
// relative path works in dev, headless tests, and installed builds). Grains:
// assets/brush-grains/graphite.jpg (pencil) + paper.png, drawn by
// scripts/brush-textures and scripts/gen-paper-grain.mjs, ship bundled;
// Paper/tooth macros drive grainDepth against them. Every
// shape or grain referenced here must be in BOTH CMakeLists.txt brush-asset
// copy lists (mac + windows) or installed builds silently lose it.

import { createDefaultBrushDefinition } from "../node-types"
import type { BrushCategoryDef, BrushMacroDef } from "./types"
import { lerp } from "./apply"

// Size floor 0 at a slider's pointed end hides the live stroke front for a
// paint tick (#310, #931); #310's Nikko tip keeps it.
const LIVE_TIP = 0.12
const INK_TAPER_DEFAULT = 0.9
const PENCIL_POINT_DEFAULT = 0.65
const PIGMENT_DEFAULT = 0.6

/** Charcoal's "Taper: Blunt ... Pointed": size only, no opacity taper (on
 *  height grain it hides the live front too), tiny live tip. */
function taperMacro(defaultValue: number): BrushMacroDef {
    return {
        key: "taper",
        label: "Taper",
        minLabel: "Blunt",
        maxLabel: "Pointed",
        defaultValue,
        apply: (t) => ({
            taperStartLength: lerp(0, 0.3, t),
            taperEndLength: lerp(0, 0.35, t),
            taperSize: lerp(0, 1, t),
            taperTip: lerp(0, LIVE_TIP, t),
            taperOpacity: 0,
            taperPressure: lerp(0, 0.4, t),
        }),
    }
}

/** Simple-mode categories, in chip render order. */
export const BRUSH_CATEGORIES: ReadonlyArray<BrushCategoryDef> = [
    {
        id: "pencil",
        label: "Pencil",
        icon: "ui-pencil",
        recipe: {
            ...createDefaultBrushDefinition(),
            // Pitted rect tip, turned to follow the stroke (#962): the
            // rect is about 1.6:1, so a randomly turned dab reached 0.25-0.47
            // of its size across the line and the edge wandered up to three
            // times as far as Procreate's 6B. Picked from blind trials.
            shapeAssetPath: "assets/brush-shapes/brick-1.png",
            rotationMode: "fixed",
            rotationFollowStroke: true,
            rotationScatter: 0,
            // Paper tooth is what makes graphite read as graphite: a bell of
            // heights about 0.6, so the cut sweeps it smoothly, page-locked
            // (grainMode "texturized" from defaults) so overlapping strokes
            // hit the SAME tooth instead of re-randomizing it.
            grainAssetPath: "assets/brush-grains/graphite.jpg",
            // Dry-media stencil (#552 rework): the grain is a height field,
            // pressure is how deep the lead cuts into it, and the paint that
            // lands is FULLY OPAQUE — light strokes read as "painting the
            // grain texture", and crossing strokes do NOT darken each other
            // (opaque over opaque; the Procreate 6B behavior).
            grainApply: "height",
            // A notch sharper than the 0.5 default (user-tuned: "a bit more
            // grainy"): mip bias -1.5 instead of -1.
            grainDetail: 0.75,
            // Pressure crush: at max pressure the lead flattens the tooth
            // COMPLETELY (user ask: "press as hard as I can"; a 0.15 floor was
            // not enough): hard press =
            // guaranteed solid. Light/mid pressure keeps the Paper depth.
            grainDepthMin: 0,
            // Full-strength height cut at default (the user's default); the
            // Paper macro can soften it from here.
            grainDepth: 1,
            spacing: 0.2,
            smoothing: 0.2,
            // A pencil draws FINE lines: the whole pressure-size band scales
            // to 20% of the tool size (sizeMax doubles as the brush's
            // intrinsic scale — dab radius = tool size x sizeMax, and the
            // cursor ring/silhouette follows it). The Point macro's sizeMin
            // range lives inside this band; keep them in sync.
            sizeMin: 0.17,
            sizeMax: 0.2,
            // In height mode the opacity dynamics ARE the grain penetration:
            // light touch cuts only the tooth peaks (sparse opaque marks),
            // full pressure cuts to the valleys (solid ink). Floor 0.24: a
            // feather touch draws a faint grey line; curve 2 keeps the
            // midtones. flow stays 1: it caps penetration.
            opacityMin: 0.24,
            opacityMax: 1,
            opacityCurve: 2,
            flow: 1,
            // Tighter tooth than the texture's native pitch (user-tuned):
            // 0.15 fraction -> 16 x 0.15^2 = 0.36x native, so
            // the 1024px board texture reads as fine paper grain at stroke
            // scale.
            grainScale: 0.15,
            // Scrub-to-solid (#552): repeated passes without lifting fill the
            // paper tooth toward solid graphite (Procreate 6B behavior). The
            // deposit is capped at the dab envelope, so edges stay soft and a
            // single pass looks unchanged.
            buildup: 0.3,
            // Tilt: side-of-the-lead shading. Wider, lighter (height mode:
            // tiltOpacity lowers the press into the curve), deeper tooth.
            tiltAngle: 0,
            tiltSize: 0.5,
            tiltOpacity: 0.42,
            tiltGradation: 1,
        },
        macros: [
            {
                key: "hardness",
                label: "Hardness",
                minLabel: "Soft",
                maxLabel: "Hard",
                defaultValue: 0.5,
                // Soft lead (6B): marks dark at a light touch; hard press is
                // always full ink. Hard lead (6H): pale, pressure-light lines
                // with a CAPPED ceiling - a 6H can't make black no matter how
                // hard you press or scrub. The soft half keeps opacityMax at
                // 1.0 so hard-press scrubbing reaches fully opaque (the
                // buildup ceiling is the envelope); only the hard half caps.
                apply: (t) => ({
                    opacityMax: lerp(1, 0.55, Math.max(0, t * 2 - 1)),
                    opacityMin: lerp(0.34, 0.14, t),
                }),
            },
            {
                key: "point",
                label: "Point",
                minLabel: "Sharp",
                maxLabel: "Blunt",
                defaultValue: PENCIL_POINT_DEFAULT,
                // Sharp: pressure varies the width strongly + pointed tips.
                // Blunt: near-constant width, no tip shaping. sizeMin spans
                // inside the recipe's 0.2 intrinsic-scale band.
                // Sharper than the default: live tip, linear catch-up, shorter
                // end zone, no opacity taper, or the live front lags (#931).
                apply: (t) => {
                    const sharp = Math.max(0, 1 - t / PENCIL_POINT_DEFAULT)
                    return {
                        sizeMin: lerp(0.11, 0.2, t),
                        // In tool widths, so 0.2x for the line's 20% band
                        // (#962): the 20% band (9c5143964) had left it 5x
                        // longer against the line.
                        taperStartLength: lerp(0.2 * 0.2, 0, t),
                        taperEndLength: lerp(lerp(0.25, 0, t), 0.15, sharp),
                        taperSize: lerp(1, 0, t),
                        taperTip: lerp(0, LIVE_TIP, sharp),
                        taperOpacity: lerp(lerp(0.5, 0, t), 0, sharp),
                        taperPressure: lerp(lerp(0.3, 0, t), 0, sharp),
                    }
                },
            },
            {
                key: "paper",
                label: "Paper",
                minLabel: "Smooth",
                maxLabel: "Toothy",
                // Default at the Toothy end: the shipped pencil cuts at full
                // depth (grainDepth 1); dragging toward Smooth softens.
                defaultValue: 1,
                // grainDepth scales the height-field cut: smoother paper =
                // more lead contact = more coverage at the same touch. Band
                // tuned to the graphite grain's histogram (coverage at a
                // light touch ~20-30%): even Smooth keeps real tooth — a
                // pencil with zero tooth reads as marker.
                apply: (t) => ({
                    jitterLateral: lerp(0, 0.1, t),
                    spacingJitter: lerp(0, 0.4, t),
                    grainDepth: lerp(0.85, 1, t),
                }),
            },
        ],
    },
    {
        id: "ink",
        label: "Ink",
        icon: "ui-ink-nib",
        recipe: {
            ...createDefaultBrushDefinition(),
            // Modeled on the MAL "Inker" (slug malbb-studio-pen, params read
            // from library.mage). Its shape texture is a plain
            // hard circle — the PROCEDURAL dab is that exact tip (crisp
            // analytic AA), so no shapeAssetPath at all.
            spacing: 0.05,
            smoothing: 0.3,
            // Intrinsic scale 0.8 (sizeMax; dab radius = tool size x sizeMax,
            // cursor follows). The Flex macro's sizeMin range lives inside
            // this band; keep them in sync.
            sizeMax: 0.8,
            opacityMax: 1,
        },
        macros: [
            {
                key: "flex",
                label: "Flex",
                minLabel: "Rigid",
                maxLabel: "Flexible",
                defaultValue: 1,
                // A rigid nib holds one width; a flexible nib swells with
                // pressure. Default = the Inker's dramatic hairline-to-full
                // swell (sizeMin 0.003, scaled into the 0.8 band).
                apply: (t) => ({
                    sizeMin: lerp(0.72, 0.0024, t),
                }),
            },
            {
                key: "inkOpacity",
                label: "Ink",
                minLabel: "Sheer",
                maxLabel: "Solid",
                defaultValue: 0.65,
                // How solid the line is at LIGHT pressure (the opacity floor;
                // full pressure is always opaque). Solid = constant ink at
                // any pressure — the mouse-friendly end (a mouse reports a
                // fixed 0.5 pressure, so the Inker's raw 0.01 floor read as
                // "half-transparent ink" in a user report). Sheer =
                // the Inker's full feather-touch fade for pens.
                apply: (t) => ({
                    opacityMin: lerp(0.01, 1, t),
                }),
            },
            {
                key: "inkFlow",
                label: "Ink Flow",
                minLabel: "Dry",
                maxLabel: "Wet",
                defaultValue: 1,
                // Purely the flow axis now (opacity moved to the Ink macro):
                // toward Dry the pen scratches — broken flow, uneven dab
                // spacing. Owned keys stay disjoint from inkOpacity's.
                apply: (t) => ({
                    flow: lerp(0.65, 1, t),
                    spacingJitter: lerp(0.35, 0, t),
                }),
            },
            {
                key: "taper",
                label: "Taper",
                minLabel: "Blunt",
                maxLabel: "Pointed",
                defaultValue: INK_TAPER_DEFAULT,
                // Ink-specific taper (NOT Charcoal's taperMacro): the Inker
                // tapers by SIZE only, with long zones — default 0.9 lands on
                // its measured values (start 0.25, end 0.4, taperSize 0.9).
                // Past it the live tip ramps in (#931).
                apply: (t) => ({
                    taperStartLength: lerp(0, 0.28, t),
                    taperEndLength: lerp(0, 0.44, t),
                    taperSize: lerp(0, 1, t),
                    taperTip: lerp(0, LIVE_TIP, Math.max(0, (t - INK_TAPER_DEFAULT) / (1 - INK_TAPER_DEFAULT))),
                    taperOpacity: 0,
                    taperPressure: 0,
                }),
            },
        ],
    },
    {
        id: "marker",
        label: "Marker",
        icon: "ui-marker",
        recipe: {
            ...createDefaultBrushDefinition(),
            shapeAssetPath: "assets/brush-shapes/hard.png",
            spacing: 0.04,
            smoothing: 0.35,
            // Chisel physics: the tip's angle is FIXED (like holding a broad
            // marker), so stroke width varies with stroke direction. Follow-
            // stroke would keep the squashed axis perpendicular to the path
            // and render a uniformly thin wire instead.
            rotationMode: "fixed",
            rotationScatter: 0,
            rotationFollowStroke: false,
            rotation: 40,
            roundness: 0.55,
            sizeMin: 1,
            sizeMax: 1,
            opacityMin: 1,
            opacityMax: 1,
            flow: 0.75,
            // Overlapping passes deepen slightly — the marker layering look.
            renderingMode: "uniformGlaze",
        },
        macros: [
            {
                key: "tip",
                label: "Tip",
                minLabel: "Chisel",
                maxLabel: "Round",
                defaultValue: 0.35,
                // The dab squashes into a stroke-following chisel ellipse
                // (roundness bites because the recipe follows the stroke).
                apply: (t) => ({
                    roundness: lerp(0.3, 1, t),
                }),
            },
            {
                key: "angle",
                label: "Angle",
                minLabel: "0°",
                maxLabel: "90°",
                defaultValue: 40 / 90,
                // How the chisel is HELD: the fixed nib angle decides which
                // stroke directions run thick vs thin (0-90° covers every
                // distinct orientation; the ellipse is symmetric past that).
                // Inert at Tip = Round — a circle has no angle.
                apply: (t) => ({
                    rotation: lerp(0, 90, t),
                }),
            },
            {
                key: "inkAmount",
                label: "Ink",
                minLabel: "Dry",
                maxLabel: "Juicy",
                defaultValue: 0.7,
                // A drying marker streaks: broken flow + per-dab dropouts.
                apply: (t) => ({
                    flow: lerp(0.45, 0.9, t),
                    opacityMin: lerp(0.65, 1, t),
                    wetnessJitter: lerp(0.25, 0, t),
                }),
            },
            {
                key: "bleed",
                label: "Bleed",
                minLabel: "Crisp",
                maxLabel: "Bleeding",
                defaultValue: 0.15,
                // Alcohol-marker soak: pigment pools at the edge and the
                // paper under the stroke softens.
                apply: (t) => ({
                    wetEdges: lerp(0, 0.4, t),
                    wetBlur: lerp(0, 0.3, t),
                }),
            },
        ],
    },
    {
        id: "charcoal",
        label: "Charcoal",
        icon: "ui-charcoal",
        // Dry-media height grain: same stack as the
        // pencil - grain is a height field, pressure is the cut depth, paint
        // that lands is opaque, hard press crushes to solid - but tuned as
        // the SOFT stick: broad strokes, dark fast (opacityCurve 1.2 vs the
        // pencil's 1.6), coarser crumblier tooth, stronger tilt shading.
        recipe: {
            ...createDefaultBrushDefinition(),
            // charcoal.jpg is the bundled alternative.
            shapeAssetPath: "assets/brush-shapes/charcoal_1.png",
            rotationMode: "followStroke",
            // Coarse tooth: DARK mass ~0.3 with sparse bright peaks, the
            // inverse of the chalk grain. Light pressure leaves coarse
            // speckle on the peaks; coverage builds with pressure and the
            // crush still lands solid at a hard press.
            grainAssetPath: "assets/brush-grains/charcoal_coarse.jpg",
            grainApply: "height",
            grainDetail: 0.7,
            // Coarser than the pencil's 0.15: charcoal tooth reads at
            // roughly twice the graphite scale.
            grainScale: 0.25,
            grainDepth: 1,
            // Hard press flattens the stick into the paper = solid, same
            // guarantee as the pencil.
            grainDepthMin: 0,
            // Crumbly stick deposits generously - scrubs fill faster than
            // graphite.
            buildup: 0.4,
            spacing: 0.12,
            jitterLateral: 0.15,
            smoothing: 0.3,
            // The dry-media ceiling rule (see the pencil): buildup > 0 AND
            // top-of-curve envelope = 1 AND flow = 1, with opacityCurve
            // carrying the midtones. Floor 0.4: a light touch catches the
            // tooth; curve 2.2 keeps the midtones.
            opacityMin: 0.4,
            opacityMax: 1,
            opacityCurve: 2.2,
            flow: 1,
            // Side of the stick: broad even tone, grain kept at a hard press.
            tiltAngle: 0,
            tiltSize: 0.7,
            tiltOpacity: 0.25,
            tiltGradation: 1,
            // Full tilt: an oval along the lean, 0.6 across it.
            tiltRoundness: 0.4,
        },
        macros: [
            {
                key: "softness",
                label: "Softness",
                minLabel: "Hard",
                maxLabel: "Soft",
                defaultValue: 0.3,
                // Soft (willow): broad even at light pressure, dark at a
                // light touch, darkens fast. Hard (compressed): finer,
                // pressure-light lines that still reach black. flow stays 1
                // in height mode - flow < 1 silently caps the scrub ceiling.
                apply: (t) => ({
                    sizeMin: lerp(0.08, 0.6, t),
                    opacityMin: lerp(0.31, 0.61, t),
                    opacityCurve: lerp(2.43, 1.67, t),
                }),
            },
            {
                key: "texture",
                label: "Texture",
                minLabel: "Smooth",
                maxLabel: "Rough",
                defaultValue: 0.4,
                // Rough: dabs land looser and less evenly (the crumbly
                // stick) and the tooth sharpens.
                apply: (t) => ({
                    spacing: lerp(0.08, 0.22, t),
                    spacingJitter: lerp(0, 0.5, t),
                    jitterLateral: lerp(0, 0.35, t),
                    grainDetail: lerp(0.5, 0.85, t),
                }),
            },
            taperMacro(0),
        ],
    },
    {
        id: "paint",
        label: "Paint",
        icon: "ui-paint",
        recipe: {
            ...createDefaultBrushDefinition(),
            // First-party paint tip + grain (promoted from assets/mine,
            // baked by the paint-brush-textures fixture):
            // a Particles dot spray for the tip, a tileable cloud x tooth
            // grain in multiply mode so wet paint thins on the canvas
            // texture instead of stencilling. acrylic-smear.jpg stays
            // bundled as the alternative tip.
            shapeAssetPath: "assets/brush-shapes/paint_spray.png",
            grainAssetPath: "assets/brush-grains/paint_cloud.png",
            grainApply: "multiply",
            grainMode: "texturized",
            grainDepth: 0.35,
            grainScale: 0.25,   // 25% == 1x native (a 1024 grain tiles once per 1024 px)
            // Tuned on the probe ladder (build/paint-probe-sheet.png).
            // The bristle look is a MECHANISM, not a texture: every dot in the
            // spray tip drags a filament along the stroke when the tip rotates
            // WITH the stroke, dabs are nearly touching, and nothing jitters
            // per dab. The default random per-dab rotation (rotationMode
            // "random") turns the same tip into fuzzy spray - that was the
            // first cut. Light buildup keeps the hair streaks visible inside
            // the body instead of flooding it solid; an opacity floor keeps a
            // light touch a translucent wash.
            rotationMode: "followStroke",
            rotationFollowStroke: true,
            rotationScatter: 0,
            rotationRandomized: 0,
            spacing: 0.02,
            flow: 1,
            buildup: 0.15,
            opacityMin: 0.4,
            opacityMax: 1,
        },
        macros: [
            {
                key: "loading",
                label: "Loading",
                minLabel: "Dry Brush",
                maxLabel: "Loaded",
                defaultValue: 1,
                // Loaded at default (the recipe values). Toward Dry Brush the
                // bristles run out mid-stroke: a low charge runs dry within a
                // few widths (and keeps pulling when wet), thinner flow, no
                // buildup, and gaps along the hairs (spacing jitter).
                apply: (t) => ({
                    charge: lerp(0.6, 1, t),
                    flow: lerp(0.65, 1, t),
                    buildup: lerp(0, 0.15, t),
                    spacingJitter: lerp(0.4, 0, t),
                }),
            },
            {
                key: "wetness",
                label: "Wetness",
                minLabel: "Dry",
                maxLabel: "Wet",
                defaultValue: 0,
                // Wet paint drags what is already on the canvas along with the
                // stroke (pull: per-pixel, on a live copy of the layer) and
                // thins a little (dilution), with organic per-dab variation.
                // Dilution stays modest: 0.35 read as a pale wash, not wet paint.
                apply: (t) => ({
                    pull: lerp(0, 0.8, t),
                    dilution: lerp(0, 0.15, t),
                    wetnessJitter: lerp(0, 0.3, t),
                }),
            },
            {
                key: "bristles",
                label: "Bristles",
                minLabel: "Smooth",
                maxLabel: "Coarse",
                defaultValue: 0.45,
                // Coarse opens the dab spacing so each hair breaks into dashes,
                // and lets the tip wobble a little off the stroke direction so
                // the hairs cross. Lateral jitter stays OFF - it shatters the
                // filaments into fuzz.
                apply: (t) => ({
                    spacing: lerp(0.015, 0.05, t),
                    rotationRandomized: lerp(0, 0.08, t),
                }),
            },
        ],
    },
    {
        id: "watercolor",
        label: "Watercolor",
        icon: "ui-droplet",
        recipe: {
            ...createDefaultBrushDefinition(),
            shapeAssetPath: "assets/brush-shapes/water-blotch-1.jpg",
            spacing: 0.15,
            smoothing: 0.2,
            sizeMin: 0.6,
            sizeMax: 1,
            // Light touch = thin wash (Procreate: pressure to opacity 100%).
            opacityMin: 0.2,
            opacityMax: 1,
            flow: 0.85,
            // Tilt: wider wash (Procreate Watercolor: tilt size 34%, gradation 100%).
            tiltAngle: 0,
            tiltSize: 0.34,
            tiltGradation: 1,
            // Blending family: crossings build pigment instead of flattening.
            renderingMode: "uniformBlending",
            burntEdgesBlendMode: "multiply",
        },
        macros: [
            {
                key: "wetness",
                label: "Wetness",
                minLabel: "Damp",
                maxLabel: "Soaked",
                defaultValue: 0.5,
                apply: (t) => ({
                    dilution: lerp(0.1, 0.55, t),
                    wetBlur: lerp(0, 0.3, t),
                    wetnessJitter: lerp(0.1, 0.35, t),
                }),
            },
            {
                key: "edge",
                label: "Edge",
                minLabel: "Soft",
                maxLabel: "Dried",
                defaultValue: 0.5,
                // The dried-wash outline (Wet Edges): pigment settles where
                // the water stops, a thin darker line around the stroke with
                // a paler body. Shows live while painting.
                apply: (t) => ({
                    wetEdges: lerp(0, 1, t),
                }),
            },
            {
                key: "pigment",
                label: "Pigment",
                minLabel: "Thin",
                maxLabel: "Loaded",
                defaultValue: PIGMENT_DEFAULT,
                // Default and up never run dry (Procreate's Watercolor doesn't);
                // below, a thin wash runs dry, the Thin end after 16 widths.
                apply: (t) => ({
                    flow: lerp(0.6, 1, t),
                    opacityMin: lerp(0.05, 0.3, t),
                    charge: lerp(0.75, 1, Math.min(1, t / PIGMENT_DEFAULT)),
                }),
            },
            {
                key: "bloom",
                label: "Bloom",
                minLabel: "Clean",
                maxLabel: "Blooming",
                defaultValue: 0.35,
                // Cauliflower blooms where the wash overlaps itself + canvas
                // color pickup for wet-on-wet mixing. Pull stays modest: it
                // blends the canvas INTO the stroke, so on white paper a high
                // pull just bleaches the wash.
                apply: (t) => ({
                    burntEdges: lerp(0, 0.6, t),
                    pull: lerp(0, 0.25, t),
                }),
            },
        ],
    },
    {
        id: "airbrush",
        label: "Airbrush",
        icon: "ui-airbrush",
        recipe: {
            ...createDefaultBrushDefinition(),
            // Ultra-soft feathered tip, no grain: a smooth sprayed veil, not a
            // speckle. Tight spacing keeps it continuous. A Blending mode, so
            // strokes that overlap build tone: going over an area deepens it,
            // like holding a real airbrush on one spot, and within one stroke
            // a hard press builds too (#962: picked from blind trials
            // against Procreate's Soft Airbrush, for how overlapping strokes
            // build). Opacity runs from a faint mist at a light touch to full.
            // The tip holds still: a random turn of the soft tip roughened the
            // edge.
            shapeAssetPath: "assets/brush-shapes/ultra-soft.png",
            spacing: 0.02,
            smoothing: 0.25,
            sizeMin: 0.85,
            sizeMax: 1,
            opacityMin: 0.01,
            opacityMax: 1,
            flow: 0.2,
            // Procreate's Soft Airbrush lays a darker one pass the bigger it
            // is (0.80 with a 24.5 px mark, 0.843 at 58.6 px, 0.86 at 120 px,
            // 0.866 at Maximum size, a 204 px mark: steep at first, most of
            // the rise in by 120 px); our dab spacing scales with the tip, so
            // without this the one pass reads the same at every size. Flow
            // rises 4% from a 45 px tip (the 24.5 px mark's is 43 px, so that
            // size is unchanged) to 150 px, straight between: within 0.009 of
            // a smooth curve through Procreate's four points everywhere.
            flowSizeFrom: 45,
            flowSizeTo: 150,
            flowSizeGain: 0.04,
            renderingMode: "uniformBlending",
            rotationMode: "fixed",
            rotationScatter: 0,
            grainDepth: 0,
        },
        macros: [
            {
                key: "flow",
                label: "Flow",
                minLabel: "Light",
                maxLabel: "Heavy",
                defaultValue: 0.5,
                // How much paint the spray lays per pass. Light is a faint
                // veil that needs many passes, but still marks in one stroke
                // (0.2 laid nothing visible at the preview's pressures with the
                // 0.01 opacity floor); Heavy covers fast. The default lays
                // Procreate's one-stroke darkness at a full press.
                // (No Buildup macro: buildup is a Glaze-mode term, and in a
                // Blending mode overlap builds by itself.)
                apply: (t) => ({
                    flow: lerp(0.3, 0.9, t),
                }),
            },
            {
                key: "overspray",
                label: "Overspray",
                minLabel: "Tight",
                maxLabel: "Wide",
                defaultValue: 0,
                // Scatter the dabs off the stroke line for a wider, grainier
                // spray halo, like backing the airbrush away from the surface.
                apply: (t) => ({
                    jitterLateral: lerp(0, 0.9, t),
                    spacingJitter: lerp(0, 0.35, t),
                }),
            },
        ],
    },
    {
        id: "spray",
        label: "Spray",
        icon: "ui-spray-can",
        recipe: {
            ...createDefaultBrushDefinition(),
            // spray-fine is a real spray-can spatter: a fine speckle cloud,
            // dense centre, scattered edge specks. ONE stamp per step (count 1)
            // at tight spacing lays a continuous speckled band; the old count-3
            // + heavy-scatter recipe stamped 3 soft blobs that clumped into
            // cells instead of reading as spray. The texture already provides
            // the spread, so the jitters stay modest by default.
            shapeAssetPath: "assets/brush-shapes/spray-fine.jpg",
            spacing: 0.05,
            spacingJitter: 0.25,
            jitterLateral: 0.2,
            jitterLinear: 0.15,
            count: 1,
            sizeMin: 0.85,
            sizeMax: 1,
            // Light touch mists faintly.
            opacityMin: 0.1,
            opacityMax: 1,
            // Low flow + light buildup is the aerosol feel: each pass is a
            // faint mist and going over an area deepens smoothly. At high flow
            // the texture's dense centre saturates and the stamps clump into
            // dark cells instead of a mist.
            flow: 0.35,
            buildup: 0.35,
        },
        macros: [
            {
                key: "density",
                label: "Density",
                minLabel: "Sparse",
                maxLabel: "Dense",
                defaultValue: 0.5,
                // Tighter spacing = a more solid band; sparse leaves the paper
                // showing between spatters. Count stays 1 (more stamps clump).
                apply: (t) => ({
                    spacing: lerp(0.22, 0.04, t),
                }),
            },
            {
                key: "spread",
                label: "Spread",
                minLabel: "Narrow",
                maxLabel: "Wide",
                defaultValue: 0.4,
                // Scatter the spatter off the stroke line for a wider halo of
                // overspray, like pulling the can back from the surface.
                apply: (t) => ({
                    jitterLateral: lerp(0.05, 1.3, t),
                    jitterLinear: lerp(0.1, 0.7, t),
                }),
            },
            {
                key: "grit",
                label: "Grit",
                minLabel: "Even",
                maxLabel: "Gritty",
                defaultValue: 0.4,
                // Uneven, splattery output: the spacing stutters and occasional
                // extra stamps clot into denser flecks.
                apply: (t) => ({
                    spacingJitter: lerp(0.1, 0.7, t),
                    countJitter: lerp(0, 0.6, t),
                }),
            },
        ],
    },
    {
        id: "blender",
        label: "Blender",
        icon: "ui-smudge",
        recipe: {
            ...createDefaultBrushDefinition(),
            // Mixes and softens paint already down and lays none of its own
            // (#962): all water (dilution 1, so the dab
            // deposits nothing), a drag through what is under it (pull) and a
            // melt under the tip (wet blur), both on the native wet path. A
            // soft round tip, held still, so the blend has no texture of its
            // own; pressure sizes the footprint, and the drag scales with it.
            shapeAssetPath: "assets/brush-shapes/soft.png",
            rotationMode: "fixed",
            rotationScatter: 0,
            spacing: 0.05,
            smoothing: 0.3,
            sizeMin: 0.7,
            sizeMax: 1,
            opacityMin: 0.3,
            opacityMax: 1,
            flow: 1,
            dilution: 1,
            charge: 1,
            grainDepth: 0,
            // On white there is no paint to move: its thumbnail shows it
            // blending colour bands.
            previewBackdrop: "paint",
        },
        macros: [
            {
                key: "strength",
                label: "Strength",
                minLabel: "Gentle",
                maxLabel: "Strong",
                defaultValue: 0.5,
                // How far it drags the paint along: Gentle nudges an edge,
                // Strong carries one colour well into the next.
                apply: (t) => ({
                    pull: lerp(0.25, 0.95, t),
                }),
            },
            {
                key: "softness",
                label: "Softness",
                minLabel: "Crisp",
                maxLabel: "Soft",
                defaultValue: 0.4,
                // How much it melts edges under the tip: Crisp only drags,
                // keeping the strokes' edges; Soft blurs them into each other.
                apply: (t) => ({
                    wetMixBlur: lerp(0, 0.7, t),
                }),
            },
        ],
    },
    {
        id: "glow",
        label: "Glow",
        icon: "ui-zap",
        recipe: {
            ...createDefaultBrushDefinition(),
            // Light: rim light, sparks, neon, sun through leaves (#962). It
            // adds its colour to what it crosses (linear dodge) instead of
            // covering it, so a light colour goes white-hot over mid tones
            // and paints nothing on white. The glow tip is a hot core in a
            // faint wide halo. Flat within a stroke; passes add up.
            shapeAssetPath: "assets/brush-shapes/glow.png",
            blendMode: "add",
            // Light added to white shows nothing.
            previewBackdrop: "dusk",
            rotationMode: "fixed",
            rotationScatter: 0,
            spacing: 0.03,
            smoothing: 0.3,
            sizeMin: 0.6,
            sizeMax: 1,
            opacityMin: 0.05,
            opacityMax: 1,
            flow: 0.5,
            grainDepth: 0,
        },
        macros: [
            {
                key: "intensity",
                label: "Intensity",
                minLabel: "Faint",
                maxLabel: "Hot",
                defaultValue: 0.5,
                // How much light each pass adds: Faint needs several passes
                // to bloom; Hot burns to white in one over mid tones.
                apply: (t) => ({
                    flow: lerp(0.15, 0.85, t),
                }),
            },
            {
                key: "sparkle",
                label: "Sparkle",
                minLabel: "Smooth",
                maxLabel: "Sparks",
                defaultValue: 0,
                // Scatter the glow off the stroke line in uneven steps: a
                // smooth beam at Smooth, a trail of sparks and dust at Sparks.
                apply: (t) => ({
                    jitterLateral: lerp(0, 1.2, t),
                    spacingJitter: lerp(0, 0.6, t),
                    spacing: lerp(0.03, 0.2, t),
                }),
            },
        ],
    },
    {
        id: "pixel",
        label: "Pixel",
        icon: "ui-grid",
        recipe: {
            ...createDefaultBrushDefinition(),
            // Pixel art (docs/brush-pixel.md): hard whole pixels on the
            // canvas grid, no antialiasing, one pixel per step, so a 1 px
            // line stays 1 px at any angle. The size counts canvas pixels at
            // any zoom. No tip, grain, jitter or taper: every mark is the
            // colour itself, and a stroke never builds up over itself.
            pixelShape: "round",
            rotationMode: "fixed",
            rotationScatter: 0,
            spacing: 0.05,
            smoothing: 0,
            opacityMin: 1,
            opacityMax: 1,
            flow: 1,
            grainDepth: 0,
        },
        macros: [
            {
                key: "shape",
                label: "Shape",
                minLabel: "Round",
                maxLabel: "Square",
                defaultValue: 0,
                // From 4 px up, a round tip cuts its corners and a square
                // one fills its whole box (below that the two are the same).
                apply: (t) => ({
                    pixelShape: t < 0.5 ? "round" : "square",
                }),
            },
            {
                key: "pressure",
                label: "Pressure",
                minLabel: "Off",
                maxLabel: "Size",
                defaultValue: 0,
                // Off keeps every pixel of the stroke at the set width; Size
                // lets a light touch thin it, down to 1 px.
                apply: (t) => ({
                    sizeMin: lerp(1, 0.02, t),
                    sizeMax: 1,
                }),
            },
        ],
    },
]

/** Look up a category by id. Undefined for unknown / absent ids (a doc from
 *  a newer build with more categories degrades to "no category picked"). */
export function getBrushCategory(id: string | undefined): BrushCategoryDef | undefined {
    if (!id) return undefined
    return BRUSH_CATEGORIES.find(c => c.id === id)
}
