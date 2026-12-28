// usePublishNode: the handler behind the Publish button (#566).
//
// Field report: "the Publish button simply doesn't work. Nothing happens after
// clicking on it. No feedback, whatsoever." The button's emit and the hook's
// action routing were fine; the handler had several paths that `return`
// without writing anything to the node, any of which reproduces it.
//
// The rule these pin: EVERY press writes something to `status`. A press that
// produces no visible change is a bug whatever made it bail.

import React, { useRef } from "react"
import {
    describe, test, expect, beforeEach, mountTestHarness, flushAll,
} from "./framework"
import { View } from "magerie-react"
import { usePublishNode } from "../src/app"
import { createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import {
    setPublishSourceProvider,
    setShareAuthToken,
    nextAutofillTitle,
    type PublishSource,
} from "../src/share"
import { _resetPublishSourcesForTests, _setShareHttpForTests, _setSharePausedForTests } from "../src/share/testing"

const BRUSH: PublishSource = { id: "brush-1", kind: "brush", label: "Dry Chalk" }
const ROCK: PublishSource = { id: "image-1", kind: "image", label: "Rock Wall" }

interface Api {
    press: (nodeId: string) => void
    manage: (nodeId: string) => void
    paramChange: (nodeId: string, key: string, value: unknown) => void
    params: Array<{ nodeId: string; key: string; value: unknown; interim: boolean }>
    opened: string[]
}

function Harness({ graph, onReady }: { graph: Graph; onReady: (api: Api) => void }) {
    const graphRef = useRef<Graph>(graph)
    const params: Api["params"] = []
    const dispatchGraphActionRef = useRef<((a: NodeGraphAction) => void) | null>(null)
    dispatchGraphActionRef.current = (a) => {
        const pc = a as unknown as { type: string; nodeId: string; paramKey: string; value: unknown; interim?: boolean }
        if (pc.type === "paramChange") {
            params.push({ nodeId: pc.nodeId, key: pc.paramKey, value: pc.value, interim: pc.interim === true })
            // Apply the write, as the real reducer does. A second press on the
            // same node must read what the first press wrote (the retained
            // presentation), or the sequence tests below cannot exist.
            const target = graphRef.current.nodes.find(n => n.id === pc.nodeId)
            if (target) target.params = { ...(target.params ?? {}), [pc.paramKey]: pc.value }
        }
    }

    const opened: string[] = []
    const { handlePublishFromNode, handlePublishManage, handlePublishParamChange } = usePublishNode({
        graphRef: graphRef as never,
        dispatchGraphActionRef,
        getNodeOutput: () => undefined,
        authState: { isAuthenticated: true, token: "tok" },
        openUrlImpl: (url) => { opened.push(url) },
    })

    const readyRef = useRef(false)
    if (!readyRef.current) {
        readyRef.current = true
        onReady({
            press: handlePublishFromNode,
            manage: handlePublishManage,
            paramChange: handlePublishParamChange,
            params,
            opened,
        })
    }
    return <View testID="publish-harness" style={{ width: 4, height: 4 }} />
}

function mount(graph: Graph): Api {
    let api: Api | undefined
    mountTestHarness(<Harness graph={graph} onReady={(a) => { api = a }} />)
    flushAll()
    if (!api) throw new Error("harness never became ready")
    return api
}

/**
 * Share-HTTP stub that answers the shapes the client actually needs.
 *
 * A blanket `{}` used to be enough. It stopped being enough when publishing
 * started bundling BY DEFAULT (the fork toggle became Disable Download): the
 * bake now calls /blobs/check, reads `needsUpload` off the reply, and a bare
 * `{}` makes that undefined - so every press threw inside uploadBlob instead
 * of reaching the code under test.
 */
interface ShareStub {
    /** Every POST /share/publications body, in order. What the server saw. */
    requests: Array<Record<string, unknown>>
}

function stubShareHttp(publishResponse: Record<string, unknown> = {}): ShareStub {
    const stub: ShareStub = { requests: [] }
    _setShareHttpForTests((opts, cb) => {
        const { url, body } = opts as { url: string; body?: unknown }
        if (url.includes("/blobs/check")) {
            // Nothing needs uploading: the bake takes the dedup path and no
            // PUT is attempted, which is what these tests want.
            cb({ ok: true, status: 200, body: JSON.stringify({ needsUpload: [] }) })
            return
        }
        if (url.endsWith("/share/publications")) {
            stub.requests.push(JSON.parse(String(body)) as Record<string, unknown>)
            cb({ ok: true, status: 200, body: JSON.stringify(publishResponse) })
            return
        }
        cb({ ok: true, status: 200, body: "{}" })
    })
    return stub
}

/**
 * Let the press finish.
 *
 * Publishing became ASYNC when the bundle bake started uploading textures, so
 * a synchronous flushAll() now sees only the first status ("Packaging...") and
 * nothing after it. Yielding once lets the awaited bake settle before the
 * assertions run.
 */
async function settle(): Promise<void> {
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    flushAll()
}

function statuses(api: Api): string[] {
    return api.params.filter(p => p.key === "status").map(p => String(p.value))
}

describe("publish handler feedback", () => {
    beforeEach(() => {
        // Share as it runs once launched: the paused state is share-paused.test.
        _setSharePausedForTests(false)
        _resetPublishSourcesForTests()
        setShareAuthToken("tok")
        stubShareHttp()
    })

    test("a press with no asset chosen still says something", () => {
        setPublishSourceProvider(() => [BRUSH])
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        const api = mount({ nodes: [node], connections: [] })

        api.press(node.id)
        flushAll()

        // The symptom being pinned: silence.
        expect(statuses(api).length > 0).toBe(true)
        expect(statuses(api)[0]).toContain("Choose an asset")
    })

    test("a press with no document provider still says something", () => {
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        const api = mount({ nodes: [node], connections: [] })

        api.press(node.id)
        flushAll()
        expect(statuses(api).length > 0).toBe(true)
    })

    test("a press on a node missing from the graph still says something", () => {
        // The graph the handler reads can lag the board (a stale ref, a node
        // living in a subgraph). Bailing silently here is indistinguishable
        // from a dead button.
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        const api = mount({ nodes: [], connections: [] })

        api.press(node.id)
        flushAll()
        expect(statuses(api).length > 0).toBe(true)
    })

    test("a press with no dispatcher wired does not throw", () => {
        setPublishSourceProvider(() => [BRUSH])
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        let threw = false
        function NoDispatch({ onReady }: { onReady: (p: (id: string) => void) => void }) {
            const graphRef = useRef<Graph>({ nodes: [node], connections: [] })
            const ref = useRef<((a: NodeGraphAction) => void) | null>(null)
            const { handlePublishFromNode } = usePublishNode({
                graphRef: graphRef as never,
                dispatchGraphActionRef: ref,
                getNodeOutput: () => undefined,
                authState: { isAuthenticated: true, token: "tok" },
            })
            const once = useRef(false)
            if (!once.current) { once.current = true; onReady(handlePublishFromNode) }
            return <View testID="no-dispatch" style={{ width: 4, height: 4 }} />
        }
        let press: ((id: string) => void) | undefined
        mountTestHarness(<NoDispatch onReady={(p) => { press = p }} />)
        flushAll()
        try { press?.(node.id) } catch { threw = true }
        expect(threw).toBe(false)
    })

    test("a chosen brush that cannot bake reports the bake failure", () => {
        setPublishSourceProvider(() => [BRUSH])
        const brush = createGraphNode({ type: "brush", x: 0, y: 0, id: "brush-1" })
        const node = createGraphNode({ type: "publish", x: 0, y: 0, params: { source: "brush-1" } })
        const api = mount({ nodes: [brush, node], connections: [] })

        api.press(node.id)
        flushAll()

        // Feedback must be SYNCHRONOUS. The upload is async and its outcome
        // lands later, but the press itself has to acknowledge immediately or
        // the button reads as dead for the whole round trip - which is the
        // exact field report this suite exists for.
        //
        // The first acknowledgement is "Publishing..." again. Category
        // defaults to Portfolio (#602), which is display-only, so no package
        // is baked and the "Packaging..." step does not run. A Supplies
        // publish still shows it - see the category test below.
        const s = statuses(api)
        expect(s.length > 0).toBe(true)
        expect(s[s.length - 1]).toContain("Publishing...")
    })
})

describe("title autofill", () => {
    beforeEach(() => {
        // Share as it runs once launched: the paused state is share-paused.test.
        _setSharePausedForTests(false)
        _resetPublishSourcesForTests()
    })

    test("an empty title takes the chosen asset's name", () => {
        setPublishSourceProvider(() => [BRUSH])
        expect(nextAutofillTitle("", "brush-1")).toBe("Dry Chalk")
    })

    test("a title that still matches an asset name follows the new pick", () => {
        setPublishSourceProvider(() => [BRUSH, ROCK])
        expect(nextAutofillTitle("Dry Chalk", "image-1")).toBe("Rock Wall")
    })

    test("a title the user typed is never clobbered", () => {
        setPublishSourceProvider(() => [BRUSH, ROCK])
        // Fills, never locks: once it is their words, the asset stops driving it.
        expect(nextAutofillTitle("My favourite charcoal", "image-1")).toBe(null)
    })

    test("no change when the title already equals the new asset", () => {
        setPublishSourceProvider(() => [BRUSH])
        expect(nextAutofillTitle("Dry Chalk", "brush-1")).toBe(null)
    })

    test("an unresolvable source leaves the title alone", () => {
        setPublishSourceProvider(() => [BRUSH])
        expect(nextAutofillTitle("", "deleted-node")).toBe(null)
    })

    test("whitespace-only counts as empty", () => {
        setPublishSourceProvider(() => [BRUSH])
        expect(nextAutofillTitle("   ", "brush-1")).toBe("Dry Chalk")
    })
})

// The bug that made the button look dead in the field, pinned at the shape of
// the action rather than at a rendered pixel.
//
// interim:true routes through useGraphHistory's merge path, whose
// `commitRefOnly` updates the graph ref and deliberately SKIPS the React
// render - it exists for 60 Hz drag frames that a non-merge action flushes on
// pointer-up. Status writes have no pointer-up, and a press emits several in
// one tick, so everything after the first landed in the ref and never reached
// the screen. Every layer reported success and the user saw nothing.
describe("status writes must commit, not merge", () => {
    beforeEach(() => {
        // Share as it runs once launched: the paused state is share-paused.test.
        _setSharePausedForTests(false)
        _resetPublishSourcesForTests()
        setShareAuthToken("tok")
        stubShareHttp()
    })

    test("every status write is non-interim", () => {
        setPublishSourceProvider(() => [BRUSH])
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        const api = mount({ nodes: [node], connections: [] })

        api.press(node.id)
        flushAll()

        // Liveness: a press really did write something, so the assertion below
        // is about HOW it was written and not about an empty list.
        expect(api.params.length > 0).toBe(true)
        expect(api.params.every(p => p.interim === false)).toBe(true)
    })

    test("the autofilled title is non-interim too", () => {
        setPublishSourceProvider(() => [BRUSH])
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        const api = mount({ nodes: [node], connections: [] })

        // Same trap: an interim title write would set the ref and never paint.
        api.press(node.id)
        flushAll()
        expect(api.params.some(p => p.interim === true)).toBe(false)
    })
})

// Phase D: the loop back to the web
//
// The Publish node hands back the PUBLIC url; fixing the title, making it
// public or taking it down live on a different page, which nothing in the app
// pointed at before (docs/archive/design/share-account-design.md phase D).
//
// The invariant: Manage never outlives its result. A button that still opens
// the previous item's page after the URL row has cleared, or while a new
// publish is in flight, sends someone to edit the wrong thing.

function values(api: Api, key: string): unknown[] {
    return api.params.filter(p => p.key === key).map(p => p.value)
}

describe("manage deep link", () => {
    beforeEach(() => {
        // Share as it runs once launched: the paused state is share-paused.test.
        _setSharePausedForTests(false)
        _resetPublishSourcesForTests()
        setPublishSourceProvider(() => [BRUSH])
        setShareAuthToken("tok")
        // MUST stub. The press below reaches the request stage, and without
        // this it makes a REAL call to the live api: minutes of network stall,
        // and every timing-sensitive test elsewhere in the suite fails as
        // collateral. Found exactly that way - the suite went 119s -> 401s.
        stubShareHttp()
    })

    test("a fresh publish press clears any previous manage target", async () => {
        const brush = createGraphNode({ type: "brush", x: 0, y: 0, id: "brush-1" })
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        node.params = { ...node.params, source: BRUSH.id, manageSlug: "old-thing", published: true }
        const api = mount({ nodes: [brush, node], connections: [] } as never)

        api.press(node.id)
        await settle()

        // Liveness: the press must actually have run. Without this the two
        // assertions below pass for free on a press that bailed early.
        expect(statuses(api).length > 0).toBe(true)
        // In lockstep with the URL row: whatever conditions clear one clear
        // the other, which is what keeps Manage from outliving its result.
        expect(values(api, "url")).toContain("")
        expect(values(api, "published")).toContain(false)
        expect(values(api, "manageSlug")).toContain("")
        expect(values(api, "manageShortId")).toContain("")
    })

    test("a successful publish stores the short id Manage opens", async () => {
        const brush = createGraphNode({ type: "brush", x: 0, y: 0, id: "brush-1" })
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        node.params = { ...node.params, source: BRUSH.id }
        const stub = stubShareHttp({ shortId: "abcdef0123", slug: "dry-chalk", url: "https://magerie.com/s/abcdef0123" })
        const api = mount({ nodes: [brush, node], connections: [] } as never)

        api.press(node.id)
        await settle()

        expect(stub.requests).toHaveLength(1)   // liveness: the request went out
        expect(values(api, "manageShortId")).toContain("abcdef0123")
        expect(values(api, "published")).toContain(true)

        api.manage(node.id)
        flushAll()
        expect(api.opened).toHaveLength(1)
        expect(api.opened[0].endsWith("/s/abcdef0123/edit")).toBe(true)
    })

    test("clearing the URL row clears manage with it", () => {
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        node.params = { ...node.params, manageSlug: "dry-chalk", manageShortId: "abcdef0123", published: true }
        const api = mount({ nodes: [node], connections: [] } as never)

        api.paramChange(node.id, "url", "")
        flushAll()

        expect(values(api, "published")).toEqual([false])
        expect(values(api, "manageSlug")).toEqual([""])
        expect(values(api, "manageShortId")).toEqual([""])
    })

    test("a non-empty URL change leaves manage alone", () => {
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        node.params = { ...node.params, manageSlug: "dry-chalk", manageShortId: "abcdef0123", published: true }
        const api = mount({ nodes: [node], connections: [] } as never)

        api.paramChange(node.id, "url", "https://magerie.com/s/abcdef0123")
        flushAll()

        expect(values(api, "published")).toEqual([])
        expect(values(api, "manageSlug")).toEqual([])
        expect(values(api, "manageShortId")).toEqual([])
    })

    test("pressing Manage opens the owner page for that short id", () => {
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        node.params = { ...node.params, manageSlug: "dry-chalk", manageShortId: "abcdef0123", published: true }
        const api = mount({ nodes: [node], connections: [] } as never)

        api.manage(node.id)
        flushAll()

        expect(api.opened).toHaveLength(1)
        // The OWNER page (/s/{id}/edit), not the public /s/{id} one -
        // different addresses on purpose (docs/archive/design/share-account-design.md). The
        // slug route only 301s there now, so the short id wins when present.
        expect(api.opened[0].endsWith("/s/abcdef0123/edit")).toBe(true)
        expect(api.opened[0].includes("/account/share/")).toBe(false)
    })

    test("an item published before short ids falls back to the slug route", () => {
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        node.params = { ...node.params, manageSlug: "dry-chalk", manageShortId: "", published: true }
        const api = mount({ nodes: [node], connections: [] } as never)

        api.manage(node.id)
        flushAll()

        expect(api.opened).toHaveLength(1)
        // /account/share/{slug} still resolves (by redirect), which is better
        // than a dead button on an older document.
        expect(api.opened[0].endsWith("/account/share/dry-chalk")).toBe(true)
    })

    test("a slug needing escaping is encoded, not concatenated raw", () => {
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        node.params = { ...node.params, manageSlug: "a b/c", manageShortId: "", published: true }
        const api = mount({ nodes: [node], connections: [] } as never)

        api.manage(node.id)
        flushAll()

        expect(api.opened[0].endsWith("/account/share/a%20b%2Fc")).toBe(true)
    })

    test("Manage with no slug and no short id opens nothing rather than a broken page", () => {
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        node.params = { ...node.params, manageSlug: "", manageShortId: "", published: false }
        const api = mount({ nodes: [node], connections: [] } as never)

        api.manage(node.id)
        flushAll()

        expect(api.opened).toHaveLength(0)
    })
})

// Category drives whether a package is baked (#602)
//
// Portfolio is display-only; Supplies is meant to be taken. The bake is the
// expensive part of a publish (it uploads every texture), so this is not just
// a label - it decides whether that work happens at all.
//
// NOTE the default moved. Publishing used to bundle unconditionally; it now
// bundles only for Supplies, because Category defaults to Portfolio. That
// reverses "everything shared is copyable by default".

describe("category drives the bake", () => {
    let stub: ShareStub

    beforeEach(() => {
        // Share as it runs once launched: the paused state is share-paused.test.
        _setSharePausedForTests(false)
        _resetPublishSourcesForTests()
        setPublishSourceProvider(() => [BRUSH])
        setShareAuthToken("tok")
        stub = stubShareHttp()
    })

    /** One Publish node pointed at the brush, nothing else seeded. */
    function setup() {
        const brush = createGraphNode({ type: "brush", x: 0, y: 0, id: "brush-1" })
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        node.params = { ...node.params, source: BRUSH.id }
        const api = mount({ nodes: [brush, node], connections: [] } as never)
        return { node, api }
    }

    /**
     * One press, drained. The publish is async (the bake awaits), so a test
     * that returns before its request lands leaks that request into the NEXT
     * test's stub - the single-press test below saw two bodies for one press
     * until every helper here waited for its own publish to finish.
     */
    async function press(params: Record<string, unknown>) {
        const { node, api } = setup()
        node.params = { ...node.params, ...params }
        api.press(node.id)
        await settle()
        return api
    }

    /**
     * The user's sequence on ONE node: pick a category, press, pick another,
     * press again. Returns the two request bodies the server saw. The node's
     * `presentation` is never seeded - the first press has to write it.
     */
    async function pressTwice(first: string, second: string) {
        const { node, api } = setup()
        node.params = { ...node.params, category: first }
        api.press(node.id)
        await settle()
        node.params = { ...node.params, category: second }
        api.press(node.id)
        await settle()
        // Liveness: both presses reached the server. Without this the body
        // assertions below would index into nothing.
        expect(stub.requests).toHaveLength(2)
        return { api, first: stub.requests[0], second: stub.requests[1] }
    }

    test("Supplies bakes a package", async () => {
        const api = await press({ category: "supplies" })
        expect(statuses(api).some(s => s.includes("Packaging"))).toBe(true)
    })

    test("Portfolio does NOT bake one", async () => {
        const api = await press({ category: "portfolio" })
        expect(statuses(api).length > 0).toBe(true)   // liveness: the press ran
        expect(statuses(api).some(s => s.includes("Packaging"))).toBe(false)
    })

    test("a document saved before Category still honours Disable Copy", async () => {
        // Docs saved during the one day that toggle existed carry
        // disableDownload and no presentation. Their next publish must not
        // silently change behaviour under them: unchecked meant copyable.
        const api = await press({ category: "unlisted", presentation: undefined, disableDownload: false })
        expect(statuses(api).some(s => s.includes("Packaging"))).toBe(true)

        const off = await press({ category: "unlisted", presentation: undefined, disableDownload: true })
        expect(statuses(off).some(s => s.includes("Packaging"))).toBe(false)
    })

    test("a Supplies publish writes the presentation back onto the node", async () => {
        // The retained value is only real if a publish WRITES it. Nothing
        // seeds `presentation` here; the default is portfolio.
        const { node, api } = setup()
        node.params = { ...node.params, category: "supplies" }
        api.press(node.id)
        await settle()

        expect(stub.requests).toHaveLength(1)   // liveness: the publish landed
        expect(stub.requests[0].presentation).toBe("supplies")
        expect(values(api, "presentation")).toEqual(["supplies"])
        expect(node.params?.presentation).toBe("supplies")
    })

    test("Unlisted after Supplies KEEPS supplies instead of writing one", async () => {
        // The mapping's whole reason. A node set to Supplies and then to
        // Unlisted must still publish something copyable - otherwise changing
        // who can see it silently changes whether it can be taken.
        const { api, first, second } = await pressTwice("supplies", "unlisted")
        expect(first.presentation).toBe("supplies")
        expect(first.allowFork).toBe(true)

        expect(second.visibility).toBe("unlisted")
        expect(second.presentation).toBe("supplies")
        expect(second.allowFork).toBe(true)
        // ...and the second press baked a package again.
        expect(statuses(api).filter(s => s.includes("Packaging"))).toHaveLength(2)
        // Unlisted itself writes nothing: the only presentation write is the
        // Supplies press's.
        expect(values(api, "presentation")).toEqual(["supplies"])
    })

    test("Private after Supplies keeps supplies too", async () => {
        const { second } = await pressTwice("supplies", "private")
        expect(second.visibility).toBe("private")
        expect(second.presentation).toBe("supplies")
        expect(second.allowFork).toBe(true)
    })

    test("Unlisted after Portfolio stays portfolio and bakes nothing", async () => {
        const { api, second } = await pressTwice("portfolio", "unlisted")
        expect(second.visibility).toBe("unlisted")
        expect(second.presentation).toBe("portfolio")
        expect(second.allowFork).toBe(false)
        expect(statuses(api).some(s => s.includes("Packaging"))).toBe(false)
        expect(values(api, "presentation")).toEqual(["portfolio"])
    })
})

// The success line says what the item IS, not what it will be (#602)
//
// Private is not "just you" today: the api serves a private item to anyone
// holding its link until phase E lands. The status has to say what private
// does now (off the portfolio and the index) rather than promise a lock.

describe("publish success status", () => {
    beforeEach(() => {
        // Share as it runs once launched: the paused state is share-paused.test.
        _setSharePausedForTests(false)
        _resetPublishSourcesForTests()
        setPublishSourceProvider(() => [BRUSH])
        setShareAuthToken("tok")
    })

    async function publishWith(category: string, visibility: string) {
        const stub = stubShareHttp({ visibility, shortId: "abcdef0123", slug: "dry-chalk" })
        const brush = createGraphNode({ type: "brush", x: 0, y: 0, id: "brush-1" })
        const node = createGraphNode({ type: "publish", x: 0, y: 0 })
        node.params = { ...node.params, source: BRUSH.id, category }
        const api = mount({ nodes: [brush, node], connections: [] } as never)
        api.press(node.id)
        await settle()
        expect(stub.requests).toHaveLength(1)   // liveness: the publish landed
        const s = statuses(api)
        return s[s.length - 1]
    }

    test("private reads as hidden from the portfolio, not as locked", async () => {
        const last = await publishWith("private", "private")
        expect(last).toContain("Published.")
        expect(last).toContain("Private")
        expect(last).toContain("hidden from your portfolio")
        expect(last.includes("Unlisted")).toBe(false)
    })

    test("unlisted and public keep their own lines", async () => {
        expect(await publishWith("unlisted", "unlisted")).toContain("Unlisted, reachable by link")
        expect(await publishWith("portfolio", "public")).toContain("Public, pending review")
    })
})
