// Skeleton templates (docs/design/3d-rigging-plan.md section 5): each is a
// JSON file in assets/skeleton-templates, so a new body plan is a new file
// and no code. The engine's skeletonTemplate op takes the joints; nothing
// here or there knows one body plan from another. Read once, on first ask,
// from the repo in a dev run and from the app's Resources when installed.

import type { MeshControlSpec, MeshStockPose, MeshTemplateJoint } from "../magerie"
import type { SkeletonTemplate } from "./types"

const DIR = "assets/skeleton-templates"
let cached: SkeletonTemplate[] | null = null

/** The folders a template file may be in, the first that has it winning. */
export function templateFolders(): string[] {
    const out = [DIR, `../${DIR}`, `../../${DIR}`, `../../../${DIR}`]
    const bundle = typeof magerie !== "undefined" ? magerie.fs?.bundleResourceDir : undefined
    if (bundle) {
        const sep = magerie.fs?.separator ?? "/"
        out.push(`${bundle}${sep}assets${sep}skeleton-templates`)
    }
    return out
}

function isJoint(v: unknown): v is MeshTemplateJoint {
    const j = v as Partial<MeshTemplateJoint> | null
    return !!j && typeof j.name === "string" && (j.parent === undefined || typeof j.parent === "string") &&
        Array.isArray(j.at) && j.at.length === 3 && j.at.every((c) => typeof c === "number" && Number.isFinite(c))
}

function isPose(v: unknown): v is MeshStockPose {
    const p = v as Partial<MeshStockPose> | null
    return !!p && typeof p.name === "string" && !!p.turns && typeof p.turns === "object"
}

function isControl(v: unknown): v is MeshControlSpec {
    const c = v as { kind?: unknown; joint?: unknown; name?: unknown; chain?: unknown } | null
    if (!c) return false
    if (c.kind === "ik") return typeof c.name === "string" && Array.isArray(c.chain) && c.chain.length === 3
    if (c.kind === "curl") return typeof c.name === "string" && typeof c.joint === "string"
    return (c.kind === undefined || c.kind === "fk") && typeof c.joint === "string"
}

/** A template from a file's text, or null (with the reason logged). */
export function parseSkeletonTemplate(id: string, text: string): SkeletonTemplate | null {
    try {
        const t = JSON.parse(text) as { name?: unknown; description?: unknown; joints?: unknown; orient?: unknown; rotateOrder?: unknown; rest?: unknown; poses?: unknown; controls?: unknown }
        if (!Array.isArray(t.joints) || t.joints.length === 0 || !t.joints.every(isJoint)) throw new Error("joints is not a list of { name, parent?, at }")
        // The orient rules, turn order and poses go to the engine as they
        // are; it refuses what it cannot read, with the reason.
        const template: SkeletonTemplate = {
            id, name: typeof t.name === "string" ? t.name : id, description: typeof t.description === "string" ? t.description : "",
            joints: t.joints, poses: Array.isArray(t.poses) ? t.poses.filter(isPose) : [],
        }
        if (t.orient && typeof t.orient === "object") template.orient = t.orient as SkeletonTemplate["orient"]
        if (typeof t.rotateOrder === "string") template.rotateOrder = t.rotateOrder as SkeletonTemplate["rotateOrder"]
        if (typeof t.rest === "string") template.rest = t.rest
        // The engine refuses a control it cannot read, with the reason.
        if (Array.isArray(t.controls)) template.controls = t.controls.filter(isControl)
        return template
    } catch (e) {
        console.warn(`skeleton template ${id}: ${(e as Error).message}`)
        return null
    }
}

/** Every template the app carries, by name; the first folder that has a
 *  file of an id wins. */
export function listSkeletonTemplates(): SkeletonTemplate[] {
    if (cached) return cached
    const fs = typeof magerie !== "undefined" ? magerie.fs : undefined
    const found = new Map<string, SkeletonTemplate>()
    for (const folder of fs ? templateFolders() : []) {
        if (!fs!.exists(folder)) continue
        const listed = fs!.readDir(folder)
        if (!listed.ok) continue
        for (const entry of listed.value) {
            if (!entry.isFile || !entry.name.endsWith(".json")) continue
            const id = entry.name.slice(0, -5)
            if (found.has(id)) continue
            const text = fs!.readFile(entry.path)
            const template = text.ok ? parseSkeletonTemplate(id, text.value) : null
            if (template) found.set(id, template)
        }
    }
    cached = [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
    return cached
}

/** A template file of the person's own, anywhere on disk. */
export function readSkeletonTemplateFile(path: string): { template: SkeletonTemplate } | { error: string } {
    const fs = typeof magerie !== "undefined" ? magerie.fs : undefined
    if (!fs) return { error: "no file system" }
    const text = fs.readFile(path)
    if (!text.ok) return { error: `could not read ${path}: ${text.error.message}` }
    const template = parseSkeletonTemplate(`file:${path}`, text.value)
    if (!template) return { error: `${path.split(/[\\/]/).pop() ?? path} is not a skeleton template: it needs joints, a list of { name, parent?, at }` }
    template.file = path
    return { template }
}

// A skeleton made from a template file carries the template in its rig's
// settings text (a JSON object, the key "template"), so a board opened where
// the file is not still lists it and still has its stock poses. A shipped
// template is carried by nothing: every copy of the app has it.

/** The rig settings text carrying `template` (none for a shipped one), the
 *  other keys of `settings` kept. */
export function settingsWithTemplate(settings: string | undefined, template: SkeletonTemplate): string {
    let out: Record<string, unknown> = {}
    try {
        const parsed = settings ? JSON.parse(settings) as unknown : {}
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) out = parsed as Record<string, unknown>
    } catch {
        // Settings text that is not ours: replaced.
    }
    delete out.template
    if (template.file || template.embedded) {
        const { id, file, embedded, ...data } = template
        out.template = { ...data, id: file ? `file:${file.split(/[\\/]/).pop() ?? file}` : id }
    }
    return Object.keys(out).length > 0 ? JSON.stringify(out) : ""
}

/** The template a mesh's skeleton carries, if it carries one. */
export function embeddedTemplate(meshId: string): SkeletonTemplate | undefined {
    return templateInSettings(typeof magerie !== "undefined" ? magerie.mesh?.info(meshId)?.settings : undefined)
}

/** The template a rig's settings text carries, if it carries one. */
function templateInSettings(settings: string | undefined): SkeletonTemplate | undefined {
    if (!settings) return undefined
    try {
        const t = (JSON.parse(settings) as { template?: unknown }).template as { id?: unknown } | undefined
        if (!t || typeof t !== "object") return undefined
        const template = parseSkeletonTemplate(typeof t.id === "string" ? t.id : "embedded", JSON.stringify(t))
        if (template) template.embedded = true
        return template ?? undefined
    } catch {
        return undefined
    }
}

/** The controls a skeleton shows while it stores none (the Skeleton editor's
 *  Animate view): the template it carries, else the shipped template that
 *  names most of its joints (at least half), else none (an FK circle on
 *  every joint, the engine's default). */
export function controlDefaultsFor(meshId: string): MeshControlSpec[] {
    const info = typeof magerie !== "undefined" ? magerie.mesh?.info(meshId) : undefined
    return controlDefaultsOf(info?.settings, (info?.skeleton ?? []).map(j => j.name))
}

/** controlDefaultsFor from a rig's settings text and its joints' names (a
 *  rig read without its engine: a Scene's body). */
export function controlDefaultsOf(settings: string | undefined, jointNames: readonly string[]): MeshControlSpec[] {
    const carried = templateInSettings(settings)
    if (carried?.controls) return carried.controls
    const names = new Set(jointNames)
    if (names.size === 0) return []
    let best: SkeletonTemplate | undefined
    let bestCount = 0
    for (const t of listSkeletonTemplates()) {
        if (!t.controls) continue
        const count = t.joints.filter(j => names.has(j.name)).length
        if (count > bestCount) {
            best = t
            bestCount = count
        }
    }
    return best && bestCount * 2 >= Math.min(names.size, best.joints.length) ? best.controls ?? [] : []
}

/** The templates to offer: the shipped ones, then each file in `files` that
 *  still reads, then the one `meshId`'s skeleton carries when it is none of
 *  those (by name). */
export function templateChoices(files: readonly string[], meshId?: string): SkeletonTemplate[] {
    const out = [...listSkeletonTemplates()]
    for (const path of files) {
        const read = readSkeletonTemplateFile(path)
        if ("template" in read && !out.some(t => t.name === read.template.name)) out.push(read.template)
    }
    const carried = meshId ? embeddedTemplate(meshId) : undefined
    if (carried && !out.some(t => t.name === carried.name)) out.push(carried)
    return out
}
