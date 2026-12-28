// Flipbook frame identity + defaults (#469).
//
// Frame ids name the frame's document asset (`flipbook-<nodeId>-<frameId>.png`;
// parser + builder live in document/assetReachability.ts beside the canvas
// asset convention), so they must be unique within a node and stable across
// reloads. The `frame-` prefix is LOAD-BEARING: the asset-id parser
// disambiguates on the literal `-frame-` separator (node ids are UUIDs full
// of dashes), exactly like the `-layer-` convention for canvas assets.

import type { FlipbookFrame, FlipbookParams } from "../../../video"
import { takeToken } from "../../../determinism"

/** Frame canvas default dims — matches the Image node's blank-canvas default. */
const FLIPBOOK_DEFAULT_CANVAS_SIZE = 1024

/** Playback default: the classic drawing-on-twos base rate. */
const FLIPBOOK_DEFAULT_FPS = 12

/** Maximum playback hold per frame (x1-x4, the context-menu range). */
export const FLIPBOOK_MAX_HOLD = 4

let frameCounter = 0

/** Generate a unique frame ID (see header for why the prefix matters). */
export function generateFrameId(): string {
    const take = takeToken("flipbookFrame")
    if (take) return `frame-take-${take}`
    const random = Math.random().toString(36).substring(2, 8)
    return `frame-${Date.now()}-${random}-${++frameCounter}`
}

/** Create a new frame entry with default settings. */
export function createDefaultFrame(): FlipbookFrame {
    return { id: generateFrameId(), hold: 1 }
}

/** Fresh per-node default params — one blank frame, onion on, 12 fps loop. */
export function createDefaultFlipbookParams(): FlipbookParams {
    return {
        fps: FLIPBOOK_DEFAULT_FPS,
        loop: true,
        width: FLIPBOOK_DEFAULT_CANVAS_SIZE,
        height: FLIPBOOK_DEFAULT_CANVAS_SIZE,
        backgroundOpacity: 1,
        backgroundColor: "#ffffff",
        paperOpacity: 1,
        newFrameDuplicates: false,
        onionEnabled: true,
        onionBefore: 2,
        onionAfter: 1,
        onionOpacity: 0.35,
        activeFrame: 0,
        frames: [createDefaultFrame()],
        assetRef: "",
        sourceGuid: "",
        bakeFps: 0,
        bakeFrameCount: 0,
        bakeDurationSec: 0,
        bakeRevision: 0,
        lastBakeAt: 0,
    }
}
