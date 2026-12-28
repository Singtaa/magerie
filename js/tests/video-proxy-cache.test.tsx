// Video proxies live in the OS cache, not the document (#1086). A proxy is
// filed under a key of its source (size, modified time, a hash of four sampled
// MiB and the proxy settings), stored in the node's params at Optimize time, so
// it is found without reading the source, and a source changed in place (size
// or time moved) is told apart from the one the proxy was made from.

import React from "react"
import { skip, describe, test, expect, beforeEach, afterEach, settle, repoPath, missing, mountWithProviders, mountTestHarness, click, flushAll, getText, stubNative } from "./framework"
import { createMockContext } from "./test-helpers"
import { View } from "../src/components"
import { VideoProxyNode } from "../src/node-graph/video/VideoProxyNode"
import { videoProxyNode } from "../src/nodes"
import { startProxyJob } from "../src/video"
import type { VideoProxyParams } from "../src/video"
import { useProxyCache, adoptEmbeddedProxies } from "../src/app"
import type { Graph, GraphNode } from "../src/node-graph/types"

const fixture = () => repoPath("js/tests/fixtures/video/tiny.mp4")

function proxyKeyOf(sourcePath: string, height: number): Promise<string> {
    return new Promise((resolve) => { magerie.video.proxyKey(sourcePath, height, resolve) })
}

function adopt(key: string, fromPath: string): Promise<string> {
    return new Promise((resolve) => { magerie.video.adoptProxy(key, fromPath, resolve) })
}

function write(path: string, text: string) {
    const r = magerie.fs.writeFile(path, text)
    expect(r.ok, `wrote ${path}`).toBe(true)
}

describe("video proxy cache (#1086)", () => {
    // Sources and made files sit in dir; the cache is its own folder in it.
    let dir = ""
    let cacheDir = ""
    beforeEach(() => {
        dir = magerie.fs.join(magerie.fs.tempDir, `magerie-proxy-cache-1086-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        cacheDir = magerie.fs.join(dir, "cache")
        magerie.fs.mkdir(cacheDir, true)
        magerie.video.setProxyCacheDir(cacheDir)
    })
    afterEach(() => { magerie.video.setProxyCacheDir("") })

    test("a key names the source's size and modified time, and the settings", async () => {
        const a = magerie.fs.join(dir, "a.bin")
        write(a, "x".repeat(5000))
        const k540 = await proxyKeyOf(a, 540)
        const k240 = await proxyKeyOf(a, 240)
        expect(k540, "a key").toMatch(/^5000-\d+-[0-9a-f]{32}$/)
        expect(k240 !== k540, "another height is another key").toBe(true)
        expect(await proxyKeyOf(a, 540), "stable").toBe(k540)
        expect(await proxyKeyOf(magerie.fs.join(dir, "none.bin"), 540), "no source, no key").toBe("")
    })

    test("a cached proxy is found by key, with or without its source, and not once the source changes", async () => {
        const src = magerie.fs.join(dir, "clip.bin")
        write(src, "frames ".repeat(1000))
        const key = await proxyKeyOf(src, 540)
        const made = magerie.fs.join(dir, "made.mp4")
        write(made, "proxy bytes")
        const cached = await adopt(key, made)
        expect(cached.startsWith(cacheDir) && magerie.fs.exists(cached), "adopted into the cache").toBe(true)
        expect(magerie.video.findProxyByKey(key, src), "found beside its source").toBe(cached)
        expect(magerie.video.findProxyByKey(key, ""), "found with no source given").toBe(cached)
        // The source re-rendered in place: another size. The proxy is stale.
        write(src, "other frames ".repeat(1000))
        expect(magerie.video.findProxyByKey(key, src), "stale once the source changes").toBe("")
        // The source gone (another machine, a drive unplugged): the cache plays.
        magerie.fs.delete(src)
        expect(magerie.video.findProxyByKey(key, src), "found with the source gone").toBe(cached)
        expect(magerie.video.findProxyByKey("not-a-key", ""), "a bad key finds nothing").toBe("")
    })

    test("trim keeps the cap and every key an open document uses", async () => {
        const keys: string[] = []
        for (const name of ["one", "two", "three"]) {
            const src = magerie.fs.join(dir, `${name}.bin`)
            write(src, name.repeat(400))
            const key = await proxyKeyOf(src, 540)
            const file = magerie.fs.join(dir, `${name}.mp4`)
            write(file, "p".repeat(1000))
            expect((await adopt(key, file)).length > 0, `${name} cached`).toBe(true)
            keys.push(key)
        }
        // A job still writing is not the cache's to remove.
        const writing = magerie.fs.join(cacheDir, `${keys[0]}.mp4.tmp`)
        write(writing, "in flight")

        const r = magerie.video.trimProxyCache(1500, [keys[1]])
        expect(r.keptBytes <= 1500, `kept ${r.keptBytes} bytes`).toBe(true)
        expect(keys.map((k) => magerie.video.findProxyByKey(k, "") !== ""), "only the one in use stays").toEqual([false, true, false])
        expect(r.removedFiles).toBe(2)
        expect(magerie.fs.exists(writing), "the in-flight file stays").toBe(true)
        // Under the cap nothing goes.
        expect(magerie.video.trimProxyCache(1 << 30, []).removedFiles).toBe(0)
    })

    test("createProxy files its proxy under the source's key and answers it", { timeout: 20000 }, async () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        const fx = fixture()
        // Only a transcode reports progress; a cache hit answers the file
        // without one (both engines' CreateProxy).
        const make = () => new Promise<{ path: string; key: string; progress: number }>((resolve) => {
            let progress = 0
            magerie.video.createProxy(fx, 540, () => { progress++ }, (path, key) => resolve({ path, key: key ?? "", progress }))
        })
        const first = await make()
        expect(first.path.length > 0, "a proxy").toBe(true)
        expect(first.progress > 0, "liveness: the first Optimize transcoded, reporting progress").toBe(true)
        expect(first.key, "its key").toBe(await proxyKeyOf(fx, 540))
        expect(magerie.video.findProxyByKey(first.key, fx), "findable by its key").toBe(first.path)
        // A second Optimize of the same source and settings reuses the file.
        const second = await make()
        expect([second.path, second.key]).toEqual([first.path, first.key])
        expect(second.progress, "no second transcode").toBe(0)
    })
})

describe("video proxy cache: the key reads the source off the main thread (#1086)", () => {
    test("proxyKey answers later, never inside the call", async () => {
        let key: string | undefined
        magerie.video.proxyKey(fixture(), 540, (k) => { key = k })
        expect(key, "not answered inside the call").toBe(undefined)
        await settle("the key", () => key !== undefined)
        expect((key ?? "").length > 0).toBe(true)
    })
})

// The node's half: the executor plays the cached proxy, Optimize files a key
// (never an embed), a missing proxy rebuilds, and a landed one re-runs the
// nodes that name it.
describe("a Video Proxy node plays its proxy from the cache (#1086)", () => {
    let dir = ""
    beforeEach(() => {
        dir = magerie.fs.join(magerie.fs.tempDir, `magerie-proxy-node-1086-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        magerie.fs.mkdir(magerie.fs.join(dir, "cache"), true)
        magerie.video.setProxyCacheDir(magerie.fs.join(dir, "cache"))
    })
    afterEach(() => { magerie.video.setProxyCacheDir("") })

    function probed(sourcePath: string, over: Partial<VideoProxyParams> = {}): VideoProxyParams {
        return {
            sourcePath, sourceGuid: "guid-1", duration: 2, fps: 30, width: 640, height: 360, rotation: 0,
            hasAudio: false, codec: "h264", proxyKey: "", proxyRef: "", proxyEnabled: true, proxyHeight: 540,
            ...over,
        }
    }
    async function clipSource(params: VideoProxyParams) {
        const out = await videoProxyNode.execute(params, createMockContext({}))
        if (out[0].output.type !== "video") return null
        return out[0].output.descriptor.tracks[0].clips[0].sourceRef
    }

    test("the executor plays the cached proxy, the original when stale, the proxy when the source is gone", async () => {
        const src = magerie.fs.join(dir, "clip.bin")
        write(src, "frames ".repeat(500))
        const key = await proxyKeyOf(src, 540)
        const made = magerie.fs.join(dir, "made.mp4")
        write(made, "proxy")
        const cached = await adopt(key, made)
        expect(cached.length > 0, "liveness: a cached proxy").toBe(true)

        const on = await clipSource(probed(src, { proxyKey: key }))
        expect([on?.path, on?.proxyPath], "original + its proxy").toEqual([src, cached])
        const off = await clipSource(probed(src, { proxyKey: key, proxyEnabled: false }))
        expect(off?.proxyPath, "Use optimized off").toBe(undefined)

        write(src, "re-rendered frames ".repeat(500))
        const stale = await clipSource(probed(src, { proxyKey: key }))
        expect([stale?.path, stale?.proxyPath], "a stale proxy is not played").toEqual([src, undefined])

        magerie.fs.delete(src)
        const gone = await clipSource(probed(src, { proxyKey: key }))
        expect(gone?.path, "the source gone: the cached proxy plays").toBe(cached)
    })

    test("with neither the source nor its proxy the node is empty", async () => {
        const out = await videoProxyNode.execute(
            probed(magerie.fs.join(dir, "never.mp4"), { proxyKey: "1000-1-0123456789abcdef0123456789abcdef" }),
            createMockContext({}))
        expect(out[0].output.type).toBe("empty")
    })

    function mountProxyNode(params: VideoProxyParams, commits: Array<{ paramKey: string; value: unknown }>) {
        const node: GraphNode = {
            id: "vp1086", type: "videoProxy", x: 40, y: 40, width: 240, height: 135, label: "Video Proxy",
            inputs: [], outputs: [{ id: "vp1086-out-video", name: "Video", type: "video" }],
            params: { ...params },
        }
        mountWithProviders(
            <VideoProxyNode node={node} getScale={() => 1} isSelected={false} chrome={{ onSelect: () => {}, onMove: () => {} }}
                onParamChange={(_id, paramKey, value) => { commits.push({ paramKey, value }) }}
                onParamsChange={(_id, entries) => { commits.push(...entries) }} />,
        )
        flushAll()
    }

    test("Optimize files the proxy's key, and embeds nothing", () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        let finish: ((path: string, key: string) => void) | null = null
        stubNative(magerie.video, "createProxy", (_p: string, _h: number, _onProgress: unknown, onDone: (path: string, key: string) => void) => { finish = onDone; return 11 })
        const commits: Array<{ paramKey: string; value: unknown }> = []
        mountProxyNode(probed(fixture()), commits)
        click("video-optimize-badge-vp1086")
        flushAll()
        click("video-optimize-run-vp1086")
        flushAll()
        expect(finish !== null, "liveness: the job started").toBe(true)
        const key = "5000-1-0123456789abcdef0123456789abcdef"
        finish!(magerie.fs.join(dir, "cache", `${key}.mp4`), key)
        flushAll()
        expect(commits).toEqual([
            { paramKey: "proxyHeight", value: 540 },
            { paramKey: "proxyKey", value: key },
            { paramKey: "proxyRef", value: "" },
        ])
    })

    test("a proxy missing from the cache is rebuilt, and one in it is not", () => {
        if (!magerie.video.capabilities().proxy) return skip(missing("video-proxy"))
        const calls: Array<[string, number]> = []
        let finish: ((path: string, key: string) => void) | null = null
        stubNative(magerie.video, "createProxy", (p: string, h: number, _onProgress: unknown, onDone: (path: string, key: string) => void) => {
            calls.push([p, h])
            finish = onDone
            return 12
        })
        const key = "5000-1-0123456789abcdef0123456789abcdef"
        const commits: Array<{ paramKey: string; value: unknown }> = []
        mountProxyNode(probed(fixture(), { proxyKey: key }), commits)
        expect(calls, "the missing proxy is rebuilt from the source").toEqual([[fixture(), 540]])
        expect(getText("video-proxy-state-vp1086"), "the chip shows the rebuild").toBe("optimizing")
        finish!(magerie.fs.join(dir, "cache", `${key}.mp4`), key)
        flushAll()
        expect(commits, "the same key: nothing to commit").toEqual([])
    })

    test("a proxy that lands re-runs the nodes naming its key, and trims the cache keeping them, a held video's bytes included", () => {
        let finish: ((path: string, key: string) => void) | null = null
        stubNative(magerie.video, "createProxy", (_p: string, _h: number, _onProgress: unknown, onDone: (path: string, key: string) => void) => { finish = onDone; return 13 })
        const trims: string[][] = []
        stubNative(magerie.video, "trimProxyCache", (_cap: number, keep: string[]) => { trims.push([...keep]); return { removedFiles: 0, removedBytes: 0, keptBytes: 0 } })
        const key = "5000-1-0123456789abcdef0123456789abcdef"
        const graph = {
            nodes: [
                { id: "a", type: "videoProxy", params: probed(fixture(), { proxyKey: key }) },
                { id: "b", type: "videoProxy", params: probed(fixture(), { proxyKey: "6000-1-0123456789abcdef0123456789abcdef" }) },
                { id: "c", type: "noise", params: {} },
                { id: "d", type: "video", params: { ...probed(fixture(), { proxyKey: "7000-1-0123456789abcdef0123456789abcdef" }), sourcePath: undefined, assetRef: "assets/held.mp4" } },
            ],
            connections: [],
        } as unknown as Graph
        const heldHash = "ab".repeat(32)
        const locateAsset = (ref: string) => ref === "assets/held.mp4" ? { hash: heldHash } : null
        const invalidated: string[] = []
        const engine = { invalidateNodeOutput: (id: string) => { invalidated.push(id) } }
        function Host() {
            useProxyCache({ pipelineEngine: engine, graphRef: { current: graph }, getDocumentGraph: () => graph, documentKey: 1, readAsset: () => null, locateAsset, writeQuiet: () => {} })
            return <View />
        }
        mountTestHarness(<Host />)
        flushAll()
        expect(startProxyJob(fixture(), 540), "liveness: a job").toBe(true)
        finish!(magerie.fs.join(dir, "cache", `${key}.mp4`), key)
        flushAll()
        expect(invalidated, "only the node naming the key re-runs").toEqual(["a"])
        expect(trims.at(-1)?.sort(), "the trim keeps the document's keys").toEqual([
            key, "6000-1-0123456789abcdef0123456789abcdef", "7000-1-0123456789abcdef0123456789abcdef", `e-${heldHash}`,
        ].sort())
    })
})

// A document from before the cache carried its proxy inside it. Opened where
// its source is, the proxy moves to the cache and the node keeps the key; the
// next save then sheds the bytes. With the source gone it stays embedded.
describe("an embedded proxy moves to the cache when its source is here (#1086)", () => {
    let dir = ""
    beforeEach(() => {
        dir = magerie.fs.join(magerie.fs.tempDir, `magerie-proxy-adopt-1086-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
        magerie.fs.mkdir(magerie.fs.join(dir, "cache"), true)
        magerie.video.setProxyCacheDir(magerie.fs.join(dir, "cache"))
    })
    afterEach(() => { magerie.video.setProxyCacheDir("") })

    test("the source here: cached under its key, the node writes the key and clears the ref; the source gone: kept", async () => {
        const src = magerie.fs.join(dir, "clip.bin")
        write(src, "frames ".repeat(700))
        const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer
        const readAsset = (ref: string) => ref === "assets/p-here" || ref === "assets/p-gone" ? bytes : null
        const nodes = [
            { id: "here", type: "videoProxy", params: { sourcePath: src, proxyRef: "assets/p-here", proxyKey: "", proxyHeight: 540 } },
            { id: "gone", type: "videoProxy", params: { sourcePath: magerie.fs.join(dir, "never.mp4"), proxyRef: "assets/p-gone", proxyKey: "", proxyHeight: 540 } },
            { id: "none", type: "videoProxy", params: { sourcePath: src, proxyRef: "", proxyKey: "", proxyHeight: 540 } },
        ]
        const writes: Array<[string, unknown]> = []
        adoptEmbeddedProxies(nodes, readAsset, (nodeId, entries) => { writes.push([nodeId, entries]) })
        await settle("the adoption", () => writes.length > 0)
        // The other two are skipped inside the call: no source here, no ref.
        const key = await proxyKeyOf(src, 540)
        expect(writes).toEqual([["here", [{ paramKey: "proxyKey", value: key }, { paramKey: "proxyRef", value: "" }]]])
        expect(magerie.video.findProxyByKey(key, src), "the proxy is in the cache").not.toBe("")
    })
})
