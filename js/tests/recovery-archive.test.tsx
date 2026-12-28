// A crash backup's archive commits as often whatever it holds. Its bake ran
// before the save, outside the save's transaction, so every asset was a
// commit of its own: a journal and a sync apiece, 4-12 ms each on Windows,
// 60-470 ms of main thread per backup on a large board.

import { describeIf, test, expect } from "./framework"
import { writeRecoveryArchive } from "../src/app"
import type { Graph } from "../src/node-graph"

const hasStore = typeof magerie !== "undefined" && !!magerie.blobstore?.countedIoForTests && !!magerie.gpu

/** An Image node with `layers` staged canvases whose pixels never loaded:
 *  the bake copies each from the open document (readSource), one asset each. */
function boardWithUnloadedLayers(layers: number) {
    const nodeId = "img"
    const graph: Graph = {
        nodes: [{ id: nodeId, type: "image", x: 0, y: 0, width: 200, height: 200, label: "Image", inputs: [], outputs: [] }],
        connections: [],
    } as unknown as Graph
    const state = new Map<string, string>()
    for (let i = 0; i < layers; i++) state.set(`canvasDataAssetId:layer-${i}`, `source-${i}`)
    const bytes = (ref: string) => new Uint8Array(4096).fill(ref.length + Number(ref.slice("source-".length))).buffer
    return {
        graph,
        paint: {
            getInstanceState: <T,>(id: string, key: string) => (id === nodeId ? state.get(key) : undefined) as T | undefined,
            getInstanceStateKeys: (id: string) => (id === nodeId ? [...state.keys()] : []),
            options: { freshDocument: true, readSource: bytes },
        },
    }
}

describeIf(hasStore, "a crash backup's archive (#922)", () => {
    test("commits as often with six assets as with none: the bake writes inside the save", () => {
        const blobstore = magerie.blobstore!
        const tag = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
        const write = (layers: number) => {
            const name = `recovery-archive-${layers}-${tag}.mage`
            const path = `${magerie.fs!.tempDir}/${name}`
            const board = boardWithUnloadedLayers(layers)
            blobstore.countThreadIoForTests(true, `${name}.part`)
            let commits = -1
            try {
                const built = writeRecoveryArchive(path, { name: "Board", graph: board.graph, position: {}, paint: board.paint })
                if (!built.ok) throw new Error(built.error.message)
                commits = blobstore.countedIoForTests().commits
            } finally {
                blobstore.countThreadIoForTests(false)
            }
            // Liveness: the archive holds what the bake wrote.
            const store = blobstore.openReadOnly(path)
            const assets = store?.listAssets().filter(a => a.type === "canvasData").length ?? -1
            store?.close()
            magerie.fs!.delete(path)
            return { assets, commits }
        }
        const none = write(0), six = write(6)
        expect({ none: none.assets, six: six.assets }).toEqual({ none: 0, six: 6 })
        expect({ six: six.commits }).toEqual({ six: none.commits })
    })
})
