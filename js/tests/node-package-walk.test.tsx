// Tests for NodePackage asset marker walking + extraction plumbing
//
// Covers:
// - walkAssetMarkers: finds markers in arbitrary nested structures
// - packageFromNodes: builds pkg.assets from pre-extracted assetsByHash

import { describe, test, expect } from "./framework"
import {
    walkAssetMarkers,
    packageFromNodes,
    type AssetRef,
    type AssetMarker,
} from "../src/document/nodePackage"
import type { GraphNode, Connection } from "../src/graph-model"
import "../src/nodes"

// walkAssetMarkers — low-level traversal

describe("NodePackage: walkAssetMarkers", () => {
    test("finds a single top-level marker", () => {
        const visits: Array<{ marker: AssetMarker; path: string }> = []
        walkAssetMarkers({ $asset: "abc" }, (m, p) => visits.push({ marker: m, path: p }))
        expect(visits).toHaveLength(1)
        expect(visits[0].marker.$asset).toBe("abc")
        expect(visits[0].path).toBe("")
    })

    test("finds markers inside object fields", () => {
        const params = {
            name: "image",
            width: 512,
            assetRef: { $asset: "hash1" },
            secondary: { $asset: "hash2" },
        }
        const visits: Array<{ marker: AssetMarker; path: string }> = []
        walkAssetMarkers(params, (m, p) => visits.push({ marker: m, path: p }))
        expect(visits).toHaveLength(2)
        const paths = visits.map(v => v.path).sort()
        expect(paths[0]).toBe("assetRef")
        expect(paths[1]).toBe("secondary")
    })

    test("finds markers inside arrays", () => {
        const params = {
            layers: [
                { id: "l1", texture: { $asset: "tex1" } },
                { id: "l2", texture: { $asset: "tex2" } },
                { id: "l3" }, // no marker
            ],
        }
        const visits: Array<{ marker: AssetMarker; path: string }> = []
        walkAssetMarkers(params, (m, p) => visits.push({ marker: m, path: p }))
        expect(visits).toHaveLength(2)
        expect(visits[0].path).toBe("layers[0].texture")
        expect(visits[1].path).toBe("layers[1].texture")
    })

    test("handles deeply nested structures", () => {
        const params = {
            group: {
                subgroup: {
                    items: [
                        { data: { inner: { $asset: "deep" } } },
                    ],
                },
            },
        }
        const visits: Array<{ marker: AssetMarker; path: string }> = []
        walkAssetMarkers(params, (m, p) => visits.push({ marker: m, path: p }))
        expect(visits).toHaveLength(1)
        expect(visits[0].path).toBe("group.subgroup.items[0].data.inner")
        expect(visits[0].marker.$asset).toBe("deep")
    })

    test("ignores primitives and null/undefined", () => {
        let count = 0
        walkAssetMarkers("string", () => count++)
        walkAssetMarkers(42, () => count++)
        walkAssetMarkers(true, () => count++)
        walkAssetMarkers(null, () => count++)
        walkAssetMarkers(undefined, () => count++)
        expect(count).toBe(0)
    })

    test("does not recurse into markers themselves", () => {
        // A marker with extra fields should still only count once
        const weird = { $asset: "abc", extra: { $asset: "nested" } }
        const visits: AssetMarker[] = []
        walkAssetMarkers(weird, (m) => visits.push(m))
        expect(visits).toHaveLength(1)
        expect(visits[0].$asset).toBe("abc")
    })
})

// packageFromNodes with assetsByHash

function makeImageNode(id: string, assetRef: unknown): GraphNode {
    return {
        id,
        type: "image",
        x: 0,
        y: 0,
        label: "Image",
        inputs: [],
        outputs: [],
        params: {
            assetRef,
            canvasWidth: 1024,
            canvasHeight: 1024,
        },
    }
}

describe("NodePackage: packageFromNodes assets array", () => {
    test("empty assets when no markers in params", () => {
        const nodes: GraphNode[] = [
            {
                id: "n1",
                type: "noise",
                x: 0,
                y: 0,
                label: "Noise",
                inputs: [],
                outputs: [],
                params: { scale: 4 },
            },
        ]
        const pkg = packageFromNodes({
            nodes,
            connections: [],
            selectedNodeIds: ["n1"],
        })
        expect(pkg.assets).toHaveLength(0)
    })

    test("populates assets array from assetsByHash when markers are present", () => {
        const nodes = [makeImageNode("img1", { $asset: "abc123" })]

        const assetsByHash = new Map<string, AssetRef>([
            ["abc123", { hash: "abc123", mimeType: "image/png", size: 12345 }],
        ])

        const pkg = packageFromNodes({
            nodes,
            connections: [],
            selectedNodeIds: ["img1"],
            assetsByHash,
        })

        expect(pkg.assets).toHaveLength(1)
        expect(pkg.assets[0].hash).toBe("abc123")
        expect(pkg.assets[0].mimeType).toBe("image/png")
        expect(pkg.assets[0].size).toBe(12345)
    })

    test("drops assetsByHash entries whose hash is not referenced by any marker", () => {
        const nodes = [makeImageNode("img1", { $asset: "used-hash" })]

        const assetsByHash = new Map<string, AssetRef>([
            ["used-hash", { hash: "used-hash", mimeType: "image/png", size: 100 }],
            ["unused-hash", { hash: "unused-hash", mimeType: "image/jpeg", size: 200 }],
        ])

        const pkg = packageFromNodes({
            nodes,
            connections: [],
            selectedNodeIds: ["img1"],
            assetsByHash,
        })

        expect(pkg.assets).toHaveLength(1)
        expect(pkg.assets[0].hash).toBe("used-hash")
    })

    test("marker without matching assetsByHash entry gets a stub AssetRef", () => {
        // Caller forgot to upload this asset — marker still present, build a stub
        // so the package is self-describing and the caller can detect the gap.
        const nodes = [makeImageNode("img1", { $asset: "missing-hash" })]

        const pkg = packageFromNodes({
            nodes,
            connections: [],
            selectedNodeIds: ["img1"],
            // No assetsByHash provided
        })

        expect(pkg.assets).toHaveLength(1)
        expect(pkg.assets[0].hash).toBe("missing-hash")
        expect(pkg.assets[0].mimeType).toBe("application/octet-stream")
        expect(pkg.assets[0].size).toBe(0)
    })

    test("deduplicates assets when the same hash appears multiple times", () => {
        // Two image nodes referencing the same texture
        const nodes = [
            makeImageNode("img1", { $asset: "shared-hash" }),
            makeImageNode("img2", { $asset: "shared-hash" }),
        ]

        const assetsByHash = new Map<string, AssetRef>([
            ["shared-hash", { hash: "shared-hash", mimeType: "image/png", size: 500 }],
        ])

        const pkg = packageFromNodes({
            nodes,
            connections: [],
            selectedNodeIds: ["img1", "img2"],
            assetsByHash,
        })

        expect(pkg.assets).toHaveLength(1)
        expect(pkg.assets[0].hash).toBe("shared-hash")
    })

    test("collects markers from nested structures (e.g., layer stacks)", () => {
        const node: GraphNode = {
            id: "img1",
            type: "image",
            x: 0,
            y: 0,
            label: "Image",
            inputs: [],
            outputs: [],
            params: {
                canvasWidth: 1024,
                canvasHeight: 1024,
                layers: [
                    { id: "l1", name: "Background", texture: { $asset: "tex-bg" } },
                    { id: "l2", name: "Foreground", texture: { $asset: "tex-fg" } },
                ],
            },
        }

        const assetsByHash = new Map<string, AssetRef>([
            ["tex-bg", { hash: "tex-bg", mimeType: "image/png", size: 1000 }],
            ["tex-fg", { hash: "tex-fg", mimeType: "image/png", size: 2000 }],
        ])

        const pkg = packageFromNodes({
            nodes: [node],
            connections: [],
            selectedNodeIds: ["img1"],
            assetsByHash,
        })

        expect(pkg.assets).toHaveLength(2)
        const hashes = pkg.assets.map(a => a.hash).sort()
        expect(hashes).toEqual(["tex-bg", "tex-fg"])
    })
})
