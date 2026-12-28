// Publish node + share source resolution (#566 P1).
//
// Three things are pinned here:
//
//  1. The CLIENT<->SERVER kind contract. `api/` is a separate Worker project
//     that can't be imported into QuickJS, so (following the
//     addon-registry-contract pattern) this file independently encodes the
//     server's PUBLICATION_KINDS / ENABLED_KINDS and asserts the client
//     matches. Drift here means the node offers a source the API rejects.
//
//  2. Source resolution, including the states that are easy to get wrong:
//     a stale source must read "Missing asset" rather than silently snapping
//     to a different asset (publishing the wrong brush under the right title
//     is unrecoverable once strangers have the link), and disabled kinds must
//     be filtered OUT rather than offered and refused.
//
//  3. That the node is registered with the ports/params the publish flow and
//     the .mage round-trip depend on.

import React from "react"
import {
    describe, test, expect, beforeEach,
    mountTestHarness, expectElement, auditLayout, getElement, click,
} from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { nodeRegistry } from "../src/nodes"
import "../src/nodes"
import {
    PUBLICATION_KINDS,
    ENABLED_PUBLICATION_KINDS,
    PUBLISH_VISIBILITIES,
    PUBLISH_LICENSES,
    NO_SOURCE,
    setPublishSourceProvider,
    listPublishSources,
    subscribePublishSources,
    notifyPublishSourcesChanged,
    kindFromAssetType,
    buildSourceOptions,
    findPublishSource,
    resolvePublishTarget,
    type PublishSource,
} from "../src/share"
import { _resetPublishSourcesForTests, _setSharePausedForTests } from "../src/share/testing"

// Mirrors api/src/lib/publications.ts. Update BOTH sides together.
const SERVER_PUBLICATION_KINDS = ["brush", "image", "subgraph", "graph"]
const SERVER_ENABLED_KINDS = ["brush", "image"]
const SERVER_VISIBILITIES = ["unlisted", "public", "private"]
const SERVER_PRESENTATIONS = ["portfolio", "supplies"]
const SERVER_LICENSES = ["cc0", "cc-by", "cc-by-sa", "cc-by-nc", "all-rights-reserved"]

const BRUSH: PublishSource = { id: "brush-1", kind: "brush", label: "Dry Chalk" }
const IMAGE: PublishSource = { id: "image-1", kind: "image", label: "Rock Wall" }
const SUBGRAPH: PublishSource = { id: "sub-1", kind: "subgraph", label: "Bevel Plate" }

// Share as it runs once launched: the paused state is share-paused.test.
function resetUnpaused() {
    _resetPublishSourcesForTests()
    _setSharePausedForTests(false)
}

describe("share <-> api kind contract", () => {
    test("client kinds match the server's PUBLICATION_KINDS", () => {
        expect([...PUBLICATION_KINDS] as string[]).toEqual(SERVER_PUBLICATION_KINDS)
    })

    test("client enabled kinds match the server's ENABLED_KINDS", () => {
        expect(([...ENABLED_PUBLICATION_KINDS] as string[]).sort()).toEqual([...SERVER_ENABLED_KINDS].sort())
    })

    test("every enabled kind is a known kind", () => {
        for (const kind of ENABLED_PUBLICATION_KINDS) {
            expect(SERVER_PUBLICATION_KINDS.includes(kind)).toBe(true)
        }
    })

    // The rest of the wire vocabulary, same pattern. The api validates each
    // of these with an `includes` against its own literal, so a value the
    // node offers and the server lacks is a 400 the user cannot decode.
    test("client visibilities match the server's VISIBILITIES", () => {
        expect([...PUBLISH_VISIBILITIES] as string[]).toEqual(SERVER_VISIBILITIES)
    })

    test("client licenses match the server's LICENSES", () => {
        // Order is presentation on the client (the select's order) and
        // arbitrary on the server, so compare as sets.
        const client = PUBLISH_LICENSES.map(l => l.value as string).sort()
        expect(client).toEqual([...SERVER_LICENSES].sort())
    })

    test("the node's presentation values match the server's PRESENTATIONS", () => {
        // js/src/share has no PRESENTATIONS list of its own: the two values
        // live on the Publish node (the retained `presentation` param and the
        // Category picker that drives it), so those are what get pinned.
        const params = nodeRegistry.get("publish")?.parameters ?? {}
        const presentation = params.presentation
        const values = presentation?.type === "select" ? presentation.options.map(o => String(o.value)) : []
        expect(values).toEqual(SERVER_PRESENTATIONS)

        const category = params.category
        const categories = category?.type === "select" ? category.options.map(o => String(o.value)) : []
        for (const p of SERVER_PRESENTATIONS) {
            expect(categories.includes(p)).toBe(true)
        }
        const visibility = params.visibility
        const visibilities = visibility?.type === "select" ? visibility.options.map(o => String(o.value)) : []
        expect([...visibilities].sort()).toEqual([...SERVER_VISIBILITIES].sort())
    })

    test("kindFromAssetType maps library asset types and rejects others", () => {
        expect(kindFromAssetType("brush")).toBe("brush")
        expect(kindFromAssetType("image")).toBe("image")
        expect(kindFromAssetType("subgraph")).toBe("subgraph")
        expect(kindFromAssetType("canvas")).toBe(null)
    })
})

describe("publish source provider", () => {
    beforeEach(resetUnpaused)

    test("lists nothing when no document provider is registered", () => {
        expect(listPublishSources()).toEqual([])
    })

    test("lists the document's exported assets", () => {
        setPublishSourceProvider(() => [BRUSH, IMAGE])
        expect(listPublishSources().map(s => s.id)).toEqual(["brush-1", "image-1"])
    })

    test("filters out kinds the API cannot accept yet", () => {
        setPublishSourceProvider(() => [BRUSH, SUBGRAPH, IMAGE])
        // Liveness: the provider really did return three, so the assertion
        // below is about filtering rather than an empty provider.
        expect(listPublishSources().length).toBe(2)
        expect(listPublishSources().some(s => s.kind === "subgraph")).toBe(false)
    })

    test("a throwing provider degrades to an empty list, not a crash", () => {
        setPublishSourceProvider(() => { throw new Error("registry exploded") })
        expect(listPublishSources()).toEqual([])
    })

    test("unregister only clears its own registration", () => {
        const unregisterFirst = setPublishSourceProvider(() => [BRUSH])
        setPublishSourceProvider(() => [IMAGE])
        // The first document's cleanup must not wipe the second document's list.
        unregisterFirst()
        expect(listPublishSources().map(s => s.id)).toEqual(["image-1"])
    })

    test("notifies subscribers when the asset surface changes", () => {
        let calls = 0
        const unsubscribe = subscribePublishSources(() => { calls++ })
        notifyPublishSourcesChanged()
        expect(calls).toBe(1)
        unsubscribe()
        notifyPublishSourcesChanged()
        expect(calls).toBe(1)
    })

    test("registering a provider notifies subscribers", () => {
        let calls = 0
        subscribePublishSources(() => { calls++ })
        setPublishSourceProvider(() => [BRUSH])
        expect(calls).toBe(1)
    })
})

describe("source options", () => {
    beforeEach(resetUnpaused)

    test("labels carry the derived kind so it is visible before publishing", () => {
        const options = buildSourceOptions([BRUSH, IMAGE], NO_SOURCE)
        expect(options.map(o => o.label)).toEqual([
            "Choose an asset...",
            "Dry Chalk (brush)",
            "Rock Wall (image)",
        ])
    })

    test("an empty document reads as nothing exported, not an empty menu", () => {
        const options = buildSourceOptions([], NO_SOURCE)
        expect(options).toEqual([{ label: "Nothing exported yet", value: NO_SOURCE }])
    })

    test("a stale source stays selectable as Missing rather than snapping to another asset", () => {
        const options = buildSourceOptions([BRUSH, IMAGE], "deleted-node")
        // The stale value must still be an option, or the select cannot
        // display it and the node silently reads as pointing somewhere else.
        expect(options.some(o => o.value === "deleted-node" && o.label === "Missing asset")).toBe(true)
        // The real assets keep their own labels: no remapping.
        expect(options.filter(o => o.label === "Missing asset").length).toBe(1)
        expect(options.some(o => o.value === "brush-1" && o.label === "Dry Chalk (brush)")).toBe(true)
    })
})

describe("target resolution", () => {
    beforeEach(resetUnpaused)

    test("no document reads as No document", () => {
        expect(resolvePublishTarget("brush-1").status).toBe("No document")
    })

    test("nothing chosen, nothing exported", () => {
        setPublishSourceProvider(() => [])
        const target = resolvePublishTarget(NO_SOURCE)
        expect(target.ready).toBe(false)
        expect(target.status).toContain("Nothing exported yet")
    })

    test("nothing chosen, assets available", () => {
        setPublishSourceProvider(() => [BRUSH])
        const target = resolvePublishTarget(NO_SOURCE)
        expect(target.ready).toBe(false)
        expect(target.status).toBe("Choose an asset to publish")
    })

    test("a resolved brush is ready and names its kind", () => {
        setPublishSourceProvider(() => [BRUSH])
        const target = resolvePublishTarget("brush-1")
        expect(target.ready).toBe(true)
        expect(target.source?.kind).toBe("brush")
        expect(target.status).toBe('Publishing: Brush "Dry Chalk"')
    })

    test("an un-exported asset is not ready", () => {
        setPublishSourceProvider(() => [BRUSH])
        // Liveness: ready while exported...
        expect(resolvePublishTarget("brush-1").ready).toBe(true)
        // ...and not ready once the document stops exporting it.
        setPublishSourceProvider(() => [])
        const target = resolvePublishTarget("brush-1")
        expect(target.ready).toBe(false)
        expect(target.status).toContain("missing or no longer exported")
    })

    test("a disabled kind never resolves as ready", () => {
        setPublishSourceProvider(() => [SUBGRAPH])
        expect(resolvePublishTarget("sub-1").ready).toBe(false)
    })

    test("findPublishSource returns null for the empty selection", () => {
        setPublishSourceProvider(() => [BRUSH])
        expect(findPublishSource(NO_SOURCE)).toBe(null)
        expect(findPublishSource("brush-1")?.label).toBe("Dry Chalk")
    })
})

describe("publish node definition", () => {
    beforeEach(resetUnpaused)

    const def = () => nodeRegistry.get("publish")

    test("is wider than the default, for its text rows", () => {
        // 40% over NODE_WIDTH (220). Pinned because the value is a deliberate
        // ratio, not a nudge someone should round away.
        expect(def()?.width).toBe(308)
    })

    test("is registered under the OUTPUT category", () => {
        expect(def()).toBeTruthy()
        expect(def()?.category).toBe("OUTPUT")
        expect(def()?.displayName).toBe("Publish")
    })

    test("has no ports at all: the dropdown is the only way to choose what ships", () => {
        // An `in-image` "Cover" input read as "wire what you want to publish
        // here", because that is what the sibling Image Exporter's in-image
        // means. Keeping this at zero ports is what makes that unmisreadable.
        expect(def()?.ports.inputs).toEqual([])
        expect(def()?.ports.outputs).toEqual([])
        expect(def()?.isPassThrough).toBe(undefined)
    })

    test("carries the params the publish flow and .mage round-trip need", () => {
        const params = def()?.parameters ?? {}
        for (const key of ["source", "title", "description", "tags", "visibility",
            "license", "allowFork", "publishButton", "status", "url"]) {
            expect(params[key]).toBeTruthy()
        }
        expect(params.publishButton?.type).toBe("button")
        expect(params.source?.type).toBe("select")
    })

    test("defaults to unlisted and no-fork, so publishing is never accidentally wide open", () => {
        const defaults = def()?.getDefaultParams?.() as Record<string, unknown> | undefined
        expect(defaults?.visibility).toBe("unlisted")
        expect(defaults?.allowFork).toBe(false)
        expect(defaults?.source).toBe(NO_SOURCE)
    })

    test("the source select resolves options from the live document", () => {
        setPublishSourceProvider(() => [BRUSH])
        const schema = def()?.parameters?.source
        const resolved = schema?.type === "select" ? schema.resolveOptions?.(NO_SOURCE) : null
        expect(resolved?.map(o => o.label)).toEqual(["Choose an asset...", "Dry Chalk (brush)"])
    })

    test("the source select falls back to a static option with no document", () => {
        const schema = def()?.parameters?.source
        const resolved = schema?.type === "select" ? schema.resolveOptions?.(NO_SOURCE) : null
        expect(resolved).toEqual([{ label: "Nothing exported yet", value: NO_SOURCE }])
    })
})

// Rendering. The node ships with no custom TSX, so this is about the
// schema-driven body actually laying out, plus the ONE UX property the design
// leans on: the derived publication kind must be readable BEFORE the user
// presses Publish (see share/README.md).
describe("publish node rendering", () => {
    beforeEach(resetUnpaused)

    // getText() is declared on TextElement, not the Element that
    // findElementByTestId returns; narrow once here rather than casting inline
    // (and never widen the tests type-drift baseline to paper over it).
    // getText() is declared on TextElement (not the Element findElementByTestId
    // returns) and can hand back per-segment pieces, so coerce rather than
    // assume a bare string. Casting here keeps the tests type-drift baseline flat.
    function textOf(testId: string): string {
        const el = getElement(testId) as unknown as { getText(): unknown }
        return String(el.getText())
    }

    function mountPublish(params?: Record<string, unknown>) {
        magerie.setWindowSize(1200, 1024)
        const node = createGraphNode({ type: "publish", x: 120, y: 60, params })
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={{ nodes: [node], connections: [] } as Graph}
                onAction={() => {}}
            />,
        )
        magerie.flushLayout()
        return node
    }

    test("renders on the board with a clean layout", () => {
        setPublishSourceProvider(() => [BRUSH, IMAGE])
        const node = mountPublish()
        expectElement(`node-${node.id}`).toBeVisible()
        // Unconditioned: the node has no ports, so the pre-existing port-label
        // contrast issue (#556 class) cannot apply here. If a cover input
        // returns in P2 this will start failing, which is the correct signal.
        expect(auditLayout().filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("shows the Asset select and the Publish button", () => {
        setPublishSourceProvider(() => [BRUSH])
        const node = mountPublish()
        expectElement(`select-control-${node.id}-source-toggle`).toBeVisible()
        expectElement(`param-button-${node.id}-publishButton`).toBeVisible()
    })

    // A board with no exported assets is the real state here: the mounted
    // NodeGraph registers its own provider over the live document, replacing
    // any stub. A source the document cannot resolve must read as missing
    // rather than borrowing some other asset's name.
    test("a source the document cannot resolve reads as Missing asset", () => {
        const node = mountPublish({ source: "deleted-node" })
        const text = textOf(`select-control-${node.id}-source-value`)
        expect(text).toContain("Missing asset")
        expect(text).not.toContain("Dry Chalk")
    })
})

// The real chain, end to end: marking a node `exported` on the board must make
// it appear as a Publish source. This is the ONLY path a user has to publishing
// a brush, and it crosses four layers (board scanner -> document asset registry
// -> NodeGraph's provider registration -> share/listPublishSources). Asserting
// the pieces separately would not have caught a break in the wiring between
// them, which is exactly where this can fail.
describe("exported board assets reach the Publish node", () => {
    beforeEach(resetUnpaused)

    function mountBoard(nodes: unknown[]) {
        magerie.setWindowSize(1200, 1024)
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={{ nodes, connections: [] } as unknown as Graph}
                onAction={() => {}}
            />,
        )
        magerie.flushLayout()
    }

    test("an exported brush node becomes a publishable source", () => {
        const brush = createGraphNode({ type: "brush", x: 40, y: 40 })
        const publish = createGraphNode({ type: "publish", x: 400, y: 40 })
        mountBoard([{ ...brush, label: "Dry Chalk", exported: true }, publish])

        const sources = listPublishSources()
        expect(sources.length).toBe(1)
        expect(sources[0].kind).toBe("brush")
        expect(sources[0].label).toBe("Dry Chalk")
    })

    test("an UN-exported brush node is not publishable", () => {
        const brush = createGraphNode({ type: "brush", x: 40, y: 40 })
        const publish = createGraphNode({ type: "publish", x: 400, y: 40 })
        // Liveness: the same board with exported:true yields one source (above),
        // so an empty list here is the export gate, not an inert harness.
        mountBoard([{ ...brush, label: "Dry Chalk", exported: false }, publish])
        expect(listPublishSources()).toEqual([])
    })

    test("an exported image node becomes a publishable source", () => {
        const image = createGraphNode({ type: "image", x: 40, y: 40 })
        const publish = createGraphNode({ type: "publish", x: 400, y: 40 })
        mountBoard([{ ...image, label: "Rock Wall", exported: true }, publish])

        const sources = listPublishSources()
        expect(sources.map(s => s.kind)).toEqual(["image"])
        expect(sources[0].label).toBe("Rock Wall")
    })

    test("both kinds list together, newest board order preserved", () => {
        const brush = createGraphNode({ type: "brush", x: 40, y: 40 })
        const image = createGraphNode({ type: "image", x: 40, y: 300 })
        mountBoard([
            { ...brush, label: "Dry Chalk", exported: true },
            { ...image, label: "Rock Wall", exported: true },
            createGraphNode({ type: "publish", x: 400, y: 40 }),
        ])
        expect(listPublishSources().map(s => s.label)).toEqual(["Dry Chalk", "Rock Wall"])
    })
})

// The button. Reported symptom: pressing Publish did nothing at all, not even
// an error in the status row. That means the failure is upstream of the
// handler, so this drives the real click through a mounted board and asserts
// the action actually reaches the dispatcher.
describe("publish button dispatch", () => {
    beforeEach(resetUnpaused)

    test("pressing Publish emits a nodeButtonPress for this node", () => {
        magerie.setWindowSize(1200, 1024)
        const node = createGraphNode({ type: "publish", x: 120, y: 60 })
        const actions: Array<Record<string, unknown>> = []
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={{ nodes: [node], connections: [] } as Graph}
                onAction={(a: Record<string, unknown>) => { actions.push(a) }}
            />,
        )
        magerie.flushLayout()

        expectElement(`param-button-${node.id}-publishButton`).toBeVisible()
        click(`param-button-${node.id}-publishButton`)

        const press = actions.find(a => a.type === "nodeButtonPress")
        expect(press).toBeTruthy()
        expect(press?.nodeType).toBe("publish")
        expect(press?.buttonKey).toBe("publishButton")
        expect(press?.nodeId).toBe(node.id)
    })
})

// Feedback has to be VISIBLE, not merely written. status/url are hideWhenEmpty
// rows that appear only after a press, so they grow the node after its size
// was already decided. If the node does not grow with them, the write lands
// and the user still sees nothing - which is the reported symptom.
describe("publish node feedback rows", () => {
    beforeEach(resetUnpaused)

    function mountWith(params: Record<string, unknown>) {
        magerie.setWindowSize(1200, 1024)
        const node = createGraphNode({ type: "publish", x: 120, y: 60, params })
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={{ nodes: [node], connections: [] } as Graph}
                onAction={() => {}}
            />,
        )
        magerie.flushLayout()
        return node
    }

    test("an empty status renders no row at all (hideWhenEmpty)", () => {
        const node = mountWith({})
        expectElement(`node-${node.id}`).toBeVisible()
        // Liveness: the node itself mounted, so an absent row is the
        // hideWhenEmpty rule and not a failed mount.
        expect(magerie.findElementByTestId("text-control-body-status")).toBeFalsy()
    })

    test("a written status is visible, readable, and inside the node", () => {
        const node = mountWith({ status: "Publishing..." })
        expectElement("text-control-body-status").toBeVisible()
        expectElement("text-control-body-status").toBeInsideOf(`node-${node.id}`)
        // The row is a View; the prose inside it is the display element.
        expectElement("text-control-display-status").toBeVisible()
        expectElement("text-control-display-status").toMeetWCAG("AA")
    })

    test("a long status wraps instead of scrolling its opening words away", () => {
        // The boxed readOnly row is a TextInput with the caret pinned to the
        // end, so it shows the TAIL. For a sentence that hides the words that
        // say what happened, which is the whole message.
        const node = mountWith({ status: "Could not render a preview stroke for this brush" })
        // getScreenRect is optional on the base Element type; narrow once.
        const rectOf = (id: string) =>
            (getElement(id) as unknown as { getScreenRect(): { width: number; height: number } }).getScreenRect()
        const rect = rectOf("text-control-body-status")
        const nodeRect = rectOf(`node-${node.id}`)
        // Wrapped prose is taller than the 26px boxed row.
        expect(rect.height > 30).toBe(true)
        expect(rect.width <= nodeRect.width).toBe(true)
    })

    test("the status row carries no clear button: a result is replaced, not dismissed", () => {
        mountWith({ status: "Publishing..." })
        expect(magerie.findElementByTestId("text-control-clear-status")).toBeFalsy()
    })

    test("the url row keeps its clear button and gains a value tooltip", () => {
        mountWith({ status: "Published.", url: "https://magerie.com/s/a1b2c3d4e5" })
        expect(magerie.findElementByTestId("text-control-clear-url")).toBeTruthy()
        // Hover is the only way to read a link wider than the node.
        expect(magerie.findElementByTestId("text-control-tip-url")).toBeTruthy()
    })

    test("the Sign in button appears only when a publish was refused for a session", () => {
        const plain = mountWith({ status: "Sign in to publish" })
        // Liveness: without the flag the button must be absent...
        expect(magerie.findElementByTestId(`param-button-${plain.id}-signInButton`)).toBeFalsy()

        const flagged = mountWith({ status: "Sign in to publish", needsSignIn: true })
        // The testID lands on the button's label Text, so it is the element
        // to hold to the contrast bar.
        expectElement(`param-button-${flagged.id}-signInButton`).toBeVisible()
        expectElement(`param-button-${flagged.id}-signInButton`).toMeetWCAG("AA")
    })

    test("a written url is visible and inside the node", () => {
        const node = mountWith({
            status: "Published. Unlisted, reachable by link.",
            url: "https://magerie.com/s/a1b2c3d4e5",
        })
        expectElement("text-control-body-url").toBeVisible()
        expectElement("text-control-body-url").toBeInsideOf(`node-${node.id}`)
        expectElement("text-control-display-status").toMeetWCAG("AA")
    })

    test("a long error message still fits inside the node", () => {
        const node = mountWith({
            status: "Could not render a preview stroke for this brush",
        })
        expectElement("text-control-body-status").toBeVisible()
        expectElement("text-control-body-status").toBeInsideOf(`node-${node.id}`)
    })
})
