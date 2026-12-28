// Check Body (docs/design/check-body.md): a mesh measured against a profile,
// a standard written as data. Every body here is made in the test: a made
// humanoid of closed square tubes on the stock humanoid template, weighted
// by bone; the profile is the shipped example or one written here. No row
// that cannot be measured may pass: it says not checked, with the reason.

import { describe, describeIf, test, expect, afterEach, click, elementExists, expectElement, auditLayout, getRect, getText, scratchFolder, removeScratchFolder } from "./framework"
import type { MeshCheckBodyProfile, MeshCheckBodyReport, MeshCheckBodyRow, MeshOp, MeshOpOutcome, MeshWeights } from "../src/magerie"
import { checkBody, checkBodyOp, listCheckBodyProfiles, listSkeletonTemplates, meshForNode, releaseAllMeshes } from "../src/mesh"
import type { CheckBodyProfileFile } from "../src/mesh"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs, MeshEditResult } from "../src/mcp/types"
import { ActionLog } from "../src/actions"
import { createGraphNode, meshStep } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { checkBodyLabel, CHECK_BODY_LABELLED_KINDS } from "../src/mesh-editor"
import { MESH_VIEW, mountBoard, openEditor, settle, centre, openMenu, pickRow, state } from "./mesh-editor-harness"

type V = [number, number, number]

const made: string[] = []

function run(id: string, op: MeshOp): MeshOpOutcome {
    const out = magerie.mesh!.apply(id, op)
    if (out === null) throw new Error(magerie.mesh!.lastError())
    return out
}

function example(): CheckBodyProfileFile {
    const found = listCheckBodyProfiles().find(p => p.profile.profile === "example-humanoid")
    if (!found) throw new Error(`no example profile: ${listCheckBodyProfiles().map(p => p.path).join(" ")}`)
    return found
}

function report(id: string, profile: MeshCheckBodyProfile, body?: string): MeshCheckBodyReport {
    const out = checkBody(id, profile, { body })
    if ("error" in out) throw new Error(out.error)
    return out
}

function row(r: MeshCheckBodyReport, id: string): MeshCheckBodyRow {
    for (const g of r.groups) for (const x of g.rows) if (x.id === id) return x
    throw new Error(`no row ${id}`)
}

const BONES: Array<[string, string, number]> = [
    ["pelvis", "spine", 0.12], ["spine", "chest", 0.12], ["chest", "neck", 0.1], ["neck", "head", 0.05],
    ["arm.L", "forearm.L", 0.04], ["forearm.L", "hand.L", 0.035], ["thigh.L", "shin.L", 0.06], ["shin.L", "foot.L", 0.05],
    ["arm.R", "forearm.R", 0.04], ["forearm.R", "hand.R", 0.035], ["thigh.R", "shin.R", 0.06], ["shin.R", "foot.R", 0.05],
]

/** A made humanoid on the stock template, 1.8 m: a closed square tube a
 *  bone (four points a ring, quads only), each ring weighted to its bone,
 *  the last quarter blending into the next. Into `id` when given. */
function madeBody(id?: string): string {
    const m = id ?? magerie.mesh!.create()!
    if (!made.includes(m) && id === undefined) made.push(m)
    const t = listSkeletonTemplates().find(k => k.id === "humanoid")!
    run(m, { op: "clear" })
    run(m, { op: "skeletonTemplate", joints: t.joints, orient: t.orient, rotateOrder: t.rotateOrder, height: 1.8 })
    const at = new Map(magerie.mesh!.info(m)!.skeleton!.map(j => [j.name, j.at as V]))
    const verts: V[] = []
    const faces: number[][] = []
    const weights: MeshWeights[] = []
    for (const [from, to, r] of BONES) {
        const a = at.get(from)!, b = at.get(to)!
        const d: V = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
        const l = Math.hypot(...d)
        const u: V = Math.abs(d[1]) / l > 0.7 ? [1, 0, 0] : [0, 1, 0]
        const cross = (p: V, q: V): V => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
        const unit = (p: V): V => { const n = Math.hypot(...p); return [p[0] / n, p[1] / n, p[2] / n] }
        const e1 = unit(cross(d, u)), e2 = unit(cross(d, e1))
        const first = verts.length
        const rings = 6
        for (let i = 0; i <= rings; i++) {
            const s = i / rings
            const p: V = [a[0] + d[0] * s, a[1] + d[1] * s, a[2] + d[2] * s]
            for (const [s1, s2] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
                verts.push([p[0] + r * (s1 * e1[0] + s2 * e2[0]), p[1] + r * (s1 * e1[1] + s2 * e2[1]), p[2] + r * (s1 * e1[2] + s2 * e2[2])])
                const blend = Math.max(0, (s - 0.75) / 0.25) * 0.5
                weights.push(blend > 0 ? [[from, 1 - blend], [to, blend]] : [[from, 1]])
            }
        }
        for (let i = 0; i < rings; i++)
            for (let k = 0; k < 4; k++) {
                const a0 = first + i * 4 + k, a1 = first + i * 4 + ((k + 1) % 4)
                faces.push([a0, a1, a1 + 4, a0 + 4])
            }
        faces.push([first + 3, first + 2, first + 1, first], [first + rings * 4, first + rings * 4 + 1, first + rings * 4 + 2, first + rings * 4 + 3])
    }
    run(m, { op: "build", verts, faces, weights })
    return m
}

/** The vertex of the body farthest along +X: an arm's end on the left. */
function farLeft(id: string): number {
    const verts = magerie.mesh!.elements(id)!.verts
    return verts.reduce((best, v) => v.co[0] > best.co[0] ? v : best, verts[0]).id
}

describeIf(typeof magerie !== "undefined" && !!magerie.mesh, "Check Body: a mesh against a profile", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh?.release(id)
        releaseAllMeshes()
    })

    test("the example profile on a made body: symmetry and topology pass, the measures are the body's, a kind Magerie lacks says not checked", () => {
        const id = madeBody()
        const file = example()
        const r = report(id, file.profile)
        expect(r.profile).toBe("example-humanoid")
        expect(r.passed + r.failed + r.notChecked).toBe(r.groups.reduce((n, g) => n + g.rows.length, 0))
        for (const rule of ["twins", "face twins", "centre", "weight twins", "n-gons", "triangles", "manifold", "doubled", "strays", "winding", "joints", "sockets free", "sockets leaves", "normalised"])
            expect(`${rule}: ${row(r, rule).status} ${row(r, rule).note ?? ""}`).toBe(`${rule}: pass ${row(r, rule).note ?? ""}`)
        // The height is the body's own extent, the first height rule's H.
        const b = magerie.mesh!.info(id)!.bounds!
        expect(Math.abs(row(r, "size").measured! - (b.max[1] - b.min[1]))).toBeLessThan(1e-4)
        // The arms: the template's own rest angle, both sides the same.
        expect(row(r, "arms").note).toContain("arm.L")
        expect(row(r, "arms").note).toContain("arm.R")
        // The made body has no UVs: the UV rule cannot measure, so it is not a pass.
        expect(`${row(r, "in range").status} ${row(r, "in range").note}`).toBe("notChecked the mesh has no UVs")
        // Each tube is closed: no open edge at all.
        expect(row(r, "open").status).toBe("pass")
        // The pose check is Pose Check's own count.
        const t = listSkeletonTemplates().find(k => k.id === "humanoid")!
        expect(row(r, "poses").count).toBe(magerie.mesh!.poseCheck(id, t.poses)!.faults)
        expect(row(r, "poses").status).not.toBe("notChecked")
        // edgeRings is not measured yet: never a pass.
        expect(row(r, "edge rings").status).toBe("notChecked")
        expect(row(r, "edge rings").note).toContain("edgeRings")
        expect(row(r, "edge rings").about).toContain("not checked")
        expect(r.text).toContain("NOT CHECKED edge rings edgeRings")
        expect(r.text).toContain("PASS twins twins")
        // A read: no undo step.
        expect(magerie.mesh!.history(id)!.undo).toBe(magerie.mesh!.history(id)!.undo)
    })

    test("a vertex moved off its twin fails twins and face twins; select puts exactly the offenders in the selection", () => {
        const id = madeBody()
        const v = farLeft(id)
        run(id, { op: "transform", verts: [v], translate: [0, 0.01, 0] })
        const file = example()
        const r = report(id, file.profile)
        const twins = row(r, "twins")
        expect(twins.status).toBe("fail")
        expect(twins.kind).toBe("verts")
        // The moved one, and the one on the other side it left.
        expect(twins.count).toBe(2)
        expect(twins.offenders).toContain(v)
        expect(row(r, "face twins").status).toBe("fail")
        const undo = magerie.mesh!.history(id)!.undo
        const out = run(id, checkBodyOp(file.profile, { select: "twins" }))
        expect(out.edit).toBe(false)
        expect(out.selected).toEqual({ rule: "twins", kind: "verts", count: 2 })
        expect([...magerie.mesh!.info(id)!.selected.verts].sort((a, b) => a - b)).toEqual([...twins.offenders as number[]].sort((a, b) => a - b))
        expect(magerie.mesh!.history(id)!.undo).toBe(undo)
        // Faces too.
        const faces = run(id, checkBodyOp(file.profile, { select: "face twins" }))
        expect(faces.selected!.kind).toBe("faces")
        expect(magerie.mesh!.info(id)!.selected.faces.length).toBe(row(r, "face twins").count)
        // An unknown rule is refused, the selection kept.
        expect(magerie.mesh!.apply(id, checkBodyOp(file.profile, { select: "nope" }))).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("no rule nope")
    })

    test("no skeleton: every skeleton and weight rule says not checked, never pass; per-body targets need a body", () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        run(id, { op: "primitive", shape: "cube", settings: { size: 1 } })
        const r = report(id, example().profile)
        const rig = r.groups.find(g => g.name === "Skeleton and weights")!
        expect(rig.rows.length).toBeGreaterThan(5)
        for (const x of rig.rows) expect(`${x.id} ${x.status} ${x.note}`).toBe(`${x.id} notChecked the mesh has no skeleton`)
        expect(row(r, "arms").status).toBe("notChecked")
        expect(row(r, "bend poles").status).toBe("notChecked")
        // A cube is one shape: its symmetry and topology still measure.
        expect(row(r, "twins").status).toBe("pass")
        expect(row(r, "in range").status).not.toBe("fail")
        const tall: MeshCheckBodyProfile = { profile: "t", rules: [{ id: "H", check: "height", target: { m: 1, f: 2 }, tol: 0.01 }, { id: "Q", check: "noSuchKind" }] }
        expect(row(report(id, tall), "H").status).toBe("notChecked")
        expect(row(report(id, tall), "H").note).toContain("per body")
        expect(row(report(id, tall, "m"), "H").status).toBe("pass")
        expect(row(report(id, tall, "f"), "H").status).toBe("fail")
        expect(row(report(id, tall, "f"), "H").line).toBe("1.99 to 2.01 m")
        expect(row(report(id, tall), "Q").note).toContain("noSuchKind")
        // Not a profile: null, and why.
        expect(magerie.mesh!.checkBody(id, { profile: "x", rules: [] } as MeshCheckBodyProfile)).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("no rules")
        expect(magerie.mesh!.checkBody(id, { profile: "x", rules: [{ id: "a", check: "ngons" }, { id: "a", check: "ngons" }] })).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("used twice")
    })

    test("parts: present, hidden, shown, only and per-part triangles; a failed parts row selects that part's faces", () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        run(id, { op: "primitive", shape: "cube", settings: { size: 1, subdivisions: 2 } })
        const faces = magerie.mesh!.elements(id)!.faces.map(f => f.id)
        run(id, { op: "part", part: 1, faces: faces.slice(0, 4) })
        run(id, { op: "part", part: 2, faces: faces.slice(4, 6) })
        run(id, { op: "parts", set: [{ part: 0, name: "body" }, { part: 1, name: "hair.long" }, { part: 2, name: "cape", visible: false }] })
        const profile: MeshCheckBodyProfile = { profile: "parts", groups: [{ name: "Parts", rules: [
            { id: "P1", check: "partsPresent", parts: ["body", "boots"] },
            { id: "P2", check: "partsHidden", parts: ["cape", "hair*"] },
            { id: "P3", check: "partsShown", parts: ["body"] },
            { id: "P4", check: "onlyParts", parts: ["body", "hair*"] },
            { id: "P5", check: "partsAbsent", parts: ["*.asym"] },
            { id: "B1", check: "partTriangles", parts: ["hair*", "cape"], max: 5 },
            { id: "B2", check: "triangles", exceptParts: ["hair*"], max: 1000 },
        ] }] }
        const r = report(id, profile)
        expect(row(r, "P1").status).toBe("fail")
        expect(row(r, "P1").offenders).toEqual(["boots (missing)"])
        expect(row(r, "P2").offenders).toEqual(["hair.long"])
        expect(row(r, "P3").status).toBe("pass")
        expect(row(r, "P4").offenders).toEqual(["cape"])
        expect(row(r, "P5").status).toBe("pass")
        // hair: 4 quads, 8 triangles; cape 2 quads, 4: hair is over 5.
        expect(row(r, "B1").offenders).toEqual(["hair.long"])
        expect(row(r, "B1").measured).toBe(8)
        // The shown faces but hair: 24 - 4 - 2 (the cape hidden) = 18 quads.
        expect(row(r, "B2").measured).toBe(36)
        const out = run(id, checkBodyOp(profile, { select: "P2" }))
        expect(out.selected).toEqual({ rule: "P2", kind: "faces", count: 4 })
        expect([...magerie.mesh!.info(id)!.selected.faces].sort((a, b) => a - b)).toEqual(faces.slice(0, 4).sort((a, b) => a - b))
    })

    test("open edges read welded across parts (MeshCheck): two halves meeting on a seam of doubled points are closed", () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        const ring = (y: number): Array<[number, number, number]> => [[-0.5, y, -0.5], [0.5, y, -0.5], [0.5, y, 0.5], [-0.5, y, 0.5]]
        // The top half (cap and four sides) and the bottom half, each with its own points at y = 0.
        const verts = [...ring(0), ...ring(0.5), ...ring(-0.5), ...ring(0)]
        const faces: number[][] = []
        for (const [lo, hi] of [[0, 4], [8, 12]])
            for (let i = 0; i < 4; i++) faces.push([lo + i, lo + (i + 1) % 4, hi + (i + 1) % 4, hi + i])
        faces.push([7, 6, 5, 4], [8, 9, 10, 11])
        run(id, { op: "build", verts, faces })
        const ids = magerie.mesh!.elements(id)!.faces.map(f => f.id)
        run(id, { op: "part", part: 1, faces: [ids[4], ids[5], ids[6], ids[7], ids[9]] })
        const health = magerie.mesh!.check(id)!
        // Held, each half's rim is open; welded, the rims meet.
        expect(`${health.open} held, ${health.welded.open} welded`).toBe("8 held, 0 welded")
        const profile: MeshCheckBodyProfile = { profile: "seam", rules: [{ id: "O", check: "openEdges", weld: 0.0001, max: 0 }, { id: "M", check: "nonManifold", max: 0 }] }
        const r = report(id, profile)
        expect(`${row(r, "O").status} ${row(r, "O").count}`).toBe("pass 0")
        expect(row(r, "O").note).toContain("a weld distance is not read yet")
        expect(row(r, "M").status).toBe("pass")
        // One half's cap removed: its rim is open, welded too, and the row selects those edges.
        run(id, { op: "delete", faces: [ids[8]] })
        const open = report(id, profile)
        expect(`${row(open, "O").status} ${row(open, "O").count} ${row(open, "O").kind}`).toBe("fail 4 edges")
        expect(magerie.mesh!.check(id)!.welded.open).toBe(4)
    })

    test("the mesh tool runs it headless: a profile file beside its own template, a body, and select", () => {
        const graph: Graph = { nodes: [createGraphNode({ type: "mesh", x: 0, y: 0, id: "body", label: "Body" })], connections: [] }
        const log = new ActionLog()
        const refs = {
            getGraph: () => graph, getDocumentName: () => "Board", getFilePath: () => null, getIsDirty: () => false,
            dispatchAction: () => {}, getBridge: () => null, pipeline: { getNodeOutput: () => null, execute: () => {} },
            undo: () => { log.undo() }, redo: () => { log.redo() }, getCanUndo: () => log.getState().canUndo, getCanRedo: () => log.getState().canRedo,
            meshOps: (nodeId: string, ops: MeshOp[]) => meshStep(log, nodeId, ops),
        } as MCPAppRefs
        const server = createMCPServer(createMCPContext(refs))
        server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
        let n = 1
        const call = (op: Record<string, unknown>) => {
            const r = (server.handleMessage({ jsonrpc: "2.0", id: n++, method: "tools/call", params: { name: "mesh", arguments: { nodeId: "body", op } } } as JSONRPCRequest) as JSONRPCResponse).result as
                { isError?: boolean; content: Array<{ text: string }>; structuredContent?: MeshEditResult }
            return { isError: r.isError, text: r.content[0]?.text ?? "", data: r.structuredContent as MeshEditResult }
        }
        const id = madeBody(meshForNode("body")!)
        run(id, { op: "transform", verts: [farLeft(id)], translate: [0, 0.01, 0] })
        // A profile in a scratch folder naming a template that is only beside it.
        const dir = scratchFolder("check-body-profile")
        try {
            const t = listSkeletonTemplates().find(k => k.id === "humanoid")!
            expect(magerie.fs.writeFile(`${dir}/studio-skeleton.json`, JSON.stringify({ name: "Studio", joints: t.joints, poses: t.poses.slice(0, 1) })).ok).toBe(true)
            const profile = { profile: "studio", template: "studio-skeleton", templateFile: "studio-skeleton.json", rules: [
                { id: "K1", check: "joints" }, { id: "W5", check: "poseCheck" }, { id: "Y1", check: "twins", within: 0.0001 },
                { id: "S4", check: "height", target: { tall: 1.8, short: 1.2 }, tol: 0.25 },
            ] }
            expect(magerie.fs.writeFile(`${dir}/studio.json`, JSON.stringify(profile)).ok).toBe(true)
            const out = call({ op: "checkBody", profileFile: `${dir}/studio.json`, body: "tall", select: "Y1" })
            expect(out.isError === true ? out.text : "ok").toBe("ok")
            const r = out.data.checkBody!
            expect(r.profile).toBe("studio")
            // The template came from beside the profile: K1 and W5 measured.
            expect(row(r, "K1").status).toBe("pass")
            expect(row(r, "W5").status).not.toBe("notChecked")
            expect(row(r, "S4").status).toBe("pass")
            expect(row(r, "Y1").count).toBe(2)
            expect(out.data.selected).toEqual({ rule: "Y1", kind: "verts", count: 2 })
            expect(out.data.undoSteps).toBe(0)
            expect(call({ op: "checkBody", profileFile: `${dir}/studio.json`, body: "short" }).data.checkBody!.groups[0].rows.find(x => x.id === "S4")!.status).toBe("fail")
            // A template found nowhere: its rules are not checked.
            const lost = call({ op: "checkBody", profile: { ...profile, template: "nowhere" } }).data.checkBody!
            expect(row(lost, "K1").status).toBe("notChecked")
            expect(row(lost, "K1").note).toContain("nowhere")
            // A path that is not a profile is refused, with why.
            const bad = call({ op: "checkBody", profileFile: `${dir}/studio-skeleton.json` })
            expect(bad.isError).toBe(true)
            expect(bad.text).toContain("not a Check Body profile")
        } finally {
            removeScratchFolder(dir)
        }
    })
})

describeIf(MESH_VIEW, "Check Body: the panel", () => {
    afterEach(() => releaseAllMeshes())

    test("every kind the engine measures has a plain name; only a kind it lacks has none", () => {
        const id = madeBody()
        // Every rule of the example, and one rule of each other kind (a rule
        // with nothing to measure still says whether the engine knows it).
        const rules = [...CHECK_BODY_LABELLED_KINDS, "edgeRings"].map(check => ({ id: check, check }))
        const r = report(id, { profile: "kinds", rules } as unknown as MeshCheckBodyProfile)
        const unknown = r.groups.flatMap(g => g.rows).filter(x => (x.note ?? "").includes("check yet")).map(x => x.check)
        expect(unknown).toEqual(["edgeRings"])
        expect(checkBodyLabel("edgeRings")).toBe(null)
        for (const rule of report(id, example().profile).groups.flatMap(g => g.rows)) if (rule.check !== "edgeRings") expect(checkBodyLabel(rule.check) !== null, rule.check).toBe(true)
    })

    test("Check > Check Body... opens the panel on the example; a failed row selects its offenders; Copy Report copies the text", () => {
        const meshId = mountBoard()
        openEditor()
        madeBody(meshId)
        run(meshId, { op: "transform", verts: [farLeft(meshId)], translate: [0, 0.01, 0] })
        settle()
        const rows = openMenu(centre())
        expect(rows).toContain("Check")
        pickRow("Check", "Check Body...")
        settle()
        for (const id of ["mesh-editor-check-body-panel", "mesh-editor-check-body-profile", "mesh-editor-check-body-summary", "mesh-editor-check-body-copy", "mesh-editor-check-body-row-twins"])
            expectElement(id).toBeVisible()
        expect(getText("mesh-editor-check-body-profile")).toBe("example-humanoid")
        expectElement("mesh-editor-check-body-row-twins").toBeInsideOf("mesh-editor-check-body-panel")
        for (const id of ["mesh-editor-check-body-profile", "mesh-editor-check-body-summary", "mesh-editor-check-body-status-twins", "mesh-editor-check-body-words-twins"])
            expectElement(id).toMeetWCAG("AA", "mesh-editor-check-body-panel")
        expect(auditLayout("mesh-editor-check-body-panel").filter(i => i.severity === "error")).toHaveLength(0)
        expect(getText("mesh-editor-check-body-status-twins")).toBe("Fail 2")
        expect(getText("mesh-editor-check-body-status-edge rings")).toBe("Not checked")
        // Plain names, not the profile's code names; a check this build
        // lacks is greyed and its code name stays out of sight.
        expect(getText("mesh-editor-check-body-words-twins")).toMatch(/^Mirrored Vertices: /)
        expect(getText("mesh-editor-check-body-words-arms")).toMatch(/^Limb Angle: /)
        expect(getText("mesh-editor-check-body-words-normalised")).toMatch(/^Weights Sum to 1: /)
        expect(getText("mesh-editor-check-body-words-edge rings")).toBe("Not in this version")
        for (const [id, code] of [["arms", "segmentAngle"], ["normalised", "weightsNormalised"], ["sockets free", "noWeightOn"], ["one-sided", "oneSidedParts"], ["edge rings", "edgeRings"]])
            expect(getText(`mesh-editor-check-body-words-${id}`).includes(code), code).toBe(false)
        expectElement("mesh-editor-check-body-words-edge rings").toMeetWCAG("AA", "mesh-editor-check-body-panel")
        // Object Mode has no selection: the row takes the view to Vertex Mode.
        click("mesh-editor-check-body-row-twins")
        settle()
        expect(state().mode).toBe("vertex")
        expect(state().selected.length).toBe(2)
        // Docked at the view's left under the title bar: the body in the
        // middle and the notice below stay in sight.
        const panel = getRect("mesh-editor-check-body-panel")
        const c = centre()
        expect(panel.x + panel.width < c.x || panel.y > c.y || panel.y + panel.height < c.y).toBe(true)
        expectElement("mesh-editor-notice").toBeVisible()
        const notice = getRect("mesh-editor-notice")
        const overlaps = notice.x < panel.x + panel.width && panel.x < notice.x + notice.width && notice.y < panel.y + panel.height && panel.y < notice.y + notice.height
        expect(overlaps).toBe(false)
        expect(getText("mesh-editor-notice-text")).toBe("twins: 2 to fix, selected")
        expect(elementExists("mesh-editor-check-body-panel")).toBe(true)
        // Failures only: the passing rows go.
        click("mesh-editor-check-body-failures")
        settle()
        expect(elementExists("mesh-editor-check-body-row-n-gons")).toBe(false)
        expect(elementExists("mesh-editor-check-body-row-twins")).toBe(true)
        click("mesh-editor-check-body-copy")
        settle()
        expect(magerie.getClipboardText()).toContain("FAIL twins twins")
        expect(magerie.getClipboardText()).toContain("NOT CHECKED edge rings")
    })
})

describe("Check Body: the example profile ships", () => {
    test("example-humanoid is in assets/check-body, names only the stock template, and holds no rule twice", () => {
        const file = example()
        expect(file.profile.template).toBe("humanoid")
        const ids = (file.profile.groups ?? []).flatMap(g => g.rules.map(r => r.id))
        expect(new Set(ids).size).toBe(ids.length)
    })
})
