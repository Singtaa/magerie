// Phase 5f: floating overlay rect math (computeOverlayRect).
//
// Pure-math tests — no GPU, no React. Verifies that a lifted piece dragged
// in world space maps to the right (left, top, width, height, rotationRad)
// inside a destination Image node's pre-rotation local View space, taking
// into account both source and destination rotations.

import React from "react"
import {
    computeOverlayRect,
    makeNodeTransform,
    type FloatingOverlay,
} from "../src/lasso"
import { ImageNode } from "../src/node-graph"
import { View } from "magerie-react"
import type { GraphNode } from "../src/graph-model"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    getRect,
} from "./framework"

function makeImageNode(props: Partial<GraphNode> & { id: string; x: number; y: number }): GraphNode {
    return {
        id: props.id,
        type: "image",
        x: props.x,
        y: props.y,
        label: "Image",
        inputs: [],
        outputs: [],
        width: props.width ?? 200,
        height: props.height ?? 200,
        rotation: props.rotation,
        params: props.params,
    }
}

describe("Phase 5f - computeOverlayRect", () => {
    test("identity case: source = dest, no drag → overlay rect matches dest local rect", () => {
        const w = 100, h = 100
        const node = makeImageNode({ id: "n", x: 50, y: 60, width: w, height: h })
        const t = makeNodeTransform(node, { w, h })
        const overlay: FloatingOverlay = {
            liftedTextureId: "tex",
            canvasW: w, canvasH: h,
            sourceTransform: t,
            dragWorldDelta: { x: 0, y: 0 },
        }
        const rect = computeOverlayRect(overlay, t)
        // Identity transform — piece centre at (w/2, h/2) in dest local; rect
        // covers (0, 0)..(w, h).
        expect(rect.left).toBeCloseTo(0)
        expect(rect.top).toBeCloseTo(0)
        expect(rect.width).toBeCloseTo(w)
        expect(rect.height).toBeCloseTo(h)
        expect(rect.rotationRad).toBeCloseTo(0)
    })

    test("drag delta translates overlay 1:1 in dest local space (axis-aligned)", () => {
        const w = 100, h = 100
        const node = makeImageNode({ id: "n", x: 50, y: 60, width: w, height: h })
        const t = makeNodeTransform(node, { w, h })
        const overlay: FloatingOverlay = {
            liftedTextureId: "tex",
            canvasW: w, canvasH: h,
            sourceTransform: t,
            dragWorldDelta: { x: 25, y: -10 },
        }
        const rect = computeOverlayRect(overlay, t)
        expect(rect.left).toBeCloseTo(25)
        expect(rect.top).toBeCloseTo(-10)
        expect(rect.width).toBeCloseTo(w)
        expect(rect.height).toBeCloseTo(h)
    })

    test("source ≠ dest: piece world position maps into dest's local coord space", () => {
        // Source node at world (0, 0), dest at world (200, 100). No drag.
        // Piece (lifted from source) renders inside dest at local (-200, -100).
        const w = 50, h = 50
        const srcNode = makeImageNode({ id: "src", x: 0, y: 0, width: w, height: h })
        const dstNode = makeImageNode({ id: "dst", x: 200, y: 100, width: w, height: h })
        const sT = makeNodeTransform(srcNode, { w, h })
        const dT = makeNodeTransform(dstNode, { w, h })
        const overlay: FloatingOverlay = {
            liftedTextureId: "tex",
            canvasW: w, canvasH: h,
            sourceTransform: sT,
            dragWorldDelta: { x: 0, y: 0 },
        }
        const rect = computeOverlayRect(overlay, dT)
        expect(rect.left).toBeCloseTo(-200)
        expect(rect.top).toBeCloseTo(-100)
        expect(rect.width).toBeCloseTo(w)
        expect(rect.height).toBeCloseTo(h)
    })

    test("source rotation propagates into rect.rotationRad (dest unrotated)", () => {
        const w = 100, h = 100
        const r = 0.5  // ~28°
        const srcNode = makeImageNode({ id: "src", x: 0, y: 0, width: w, height: h, rotation: r })
        const dstNode = makeImageNode({ id: "dst", x: 200, y: 0, width: w, height: h })
        const sT = makeNodeTransform(srcNode, { w, h })
        const dT = makeNodeTransform(dstNode, { w, h })
        const overlay: FloatingOverlay = {
            liftedTextureId: "tex",
            canvasW: w, canvasH: h,
            sourceTransform: sT,
            dragWorldDelta: { x: 0, y: 0 },
        }
        const rect = computeOverlayRect(overlay, dT)
        // rotationRad = sourceRotation - destRotation = r - 0 = r
        expect(rect.rotationRad).toBeCloseTo(r)
    })

    test("dest rotation: overlay's residual rotation cancels dest's outer rotate", () => {
        // Source unrotated, dest rotated by π/4. The overlay's residual
        // rotation = -dest rotation, so the View's outer rotate (which
        // applies +destRotation) brings the total back to 0 — overlay
        // appears axis-aligned in world.
        const w = 100, h = 100
        const r = Math.PI / 4
        const srcNode = makeImageNode({ id: "src", x: 0, y: 0, width: w, height: h })
        const dstNode = makeImageNode({ id: "dst", x: 200, y: 0, width: w, height: h, rotation: r })
        const sT = makeNodeTransform(srcNode, { w, h })
        const dT = makeNodeTransform(dstNode, { w, h })
        const overlay: FloatingOverlay = {
            liftedTextureId: "tex",
            canvasW: w, canvasH: h,
            sourceTransform: sT,
            dragWorldDelta: { x: 0, y: 0 },
        }
        const rect = computeOverlayRect(overlay, dT)
        expect(rect.rotationRad).toBeCloseTo(-r)
    })

    test("ImageNode renders floating-overlay-clip wrapper and Image when overlays present", () => {
        // Mount an ImageNode with one overlay. Verify the clip wrapper exists,
        // an overlay Image element is present, and its position/size match
        // the rect produced by computeOverlayRect.
        const w = 100, h = 100
        const node: GraphNode = {
            id: "dst-node",
            type: "image",
            x: 0, y: 0,
            width: w, height: h,
            label: "Image",
            inputs: [],
            outputs: [],
            params: { canvasWidth: w, canvasHeight: h },
        }
        const sourceTransform = makeNodeTransform(node, { w, h })
        const overlay: FloatingOverlay = {
            liftedTextureId: "lifted-tex-id",
            canvasW: w, canvasH: h,
            sourceTransform,
            dragWorldDelta: { x: 30, y: 20 },
        }
        const expectedRect = computeOverlayRect(
            overlay,
            makeNodeTransform(node, { w, h }),
        )
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={false}
                    chrome={{ onSelect: () => {}, onMove: () => {} }}
                    onParamChange={() => {}}
                    floatingOverlays={[overlay]}
                />
            </View>
        )
        magerie.flushLayout()

        const clipWrapper = magerie.findElementByTestId(`floating-overlay-clip-${node.id}`)
        expect(clipWrapper).toBeDefined()

        const overlayEl = magerie.findElementByTestId(`floating-overlay-${node.id}-0`)
        expect(overlayEl).toBeDefined()
        // Verify rendered dimensions match expectedRect. Position is checked
        // via the screen rect of the overlay relative to the parent node
        // (whose top-left is at world (0, 0) here).
        const overlayRect = getRect(`floating-overlay-${node.id}-0`)
        const nodeRect = getRect(`node-${node.id}`)
        expect(overlayRect.x - nodeRect.x).toBeCloseTo(expectedRect.left)
        expect(overlayRect.y - nodeRect.y).toBeCloseTo(expectedRect.top)
        expect(overlayRect.width).toBeCloseTo(expectedRect.width)
        expect(overlayRect.height).toBeCloseTo(expectedRect.height)
    })

    test("ImageNode renders no overlay container when floatingOverlays is empty/undefined", () => {
        const node: GraphNode = {
            id: "dst-node-2",
            type: "image",
            x: 0, y: 0,
            width: 100, height: 100,
            label: "Image",
            inputs: [],
            outputs: [],
            params: { canvasWidth: 100, canvasHeight: 100 },
        }
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={false}
                    chrome={{ onSelect: () => {}, onMove: () => {} }}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()
        const clipWrapper = magerie.findElementByTestId(`floating-overlay-clip-${node.id}`)
        expect(clipWrapper).toBeUndefined()
    })

    test("piece world centre maps correctly through dest's inverse rotation", () => {
        // Dest at world (100, 100), rotated 90° (cosR=0, sinR=1, centerX=50,
        // centerY=50). Piece world centre = (150, 150) (source at origin,
        // 100×100 unrotated, no drag → centre at world (50, 50). Translate
        // dragX=100, dragY=100 → world centre (150, 150)).
        // Inverse-translate: (50, 50) relative to dest origin, then minus
        // dest centre (50, 50) = (0, 0). Inverse-rotate (cosR=0, sinR=1):
        //   localX = 0*0 + 0*1 + 50 = 50
        //   localY = -0*1 + 0*0 + 50 = 50
        // → centre at dest local (50, 50). With width/height 100, top-left
        // at (0, 0).
        const w = 100, h = 100
        const srcNode = makeImageNode({ id: "src", x: 0, y: 0, width: w, height: h })
        const dstNode = makeImageNode({ id: "dst", x: 100, y: 100, width: w, height: h, rotation: Math.PI / 2 })
        const sT = makeNodeTransform(srcNode, { w, h })
        const dT = makeNodeTransform(dstNode, { w, h })
        const overlay: FloatingOverlay = {
            liftedTextureId: "tex",
            canvasW: w, canvasH: h,
            sourceTransform: sT,
            dragWorldDelta: { x: 100, y: 100 },
        }
        const rect = computeOverlayRect(overlay, dT)
        expect(rect.left).toBeCloseTo(0)
        expect(rect.top).toBeCloseTo(0)
        // rotationRad = 0 - π/2 = -π/2
        expect(rect.rotationRad).toBeCloseTo(-Math.PI / 2)
    })
})
