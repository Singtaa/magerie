// Check Body (docs/design/check-body.md): a mesh measured against a profile,
// a standard written as data. The engine measures (magerie.mesh.checkBody and
// the checkBody op); this side reads a profile file and hands the engine the
// skeleton templates its rules name: a stock one by id
// (assets/skeleton-templates), else the profile's own templateFile beside it.

import type { MeshCheckBodyProfile, MeshCheckBodyReport, MeshOp } from "../magerie"
import { listSkeletonTemplates, parseSkeletonTemplate, templateFolders } from "./skeletonTemplates"
import type { CheckBodyProfileFile } from "./types"

const DIR = "assets/check-body"

function isProfile(v: unknown): v is MeshCheckBodyProfile {
    const p = v as Partial<MeshCheckBodyProfile> | null
    return !!p && typeof p === "object" && typeof p.profile === "string" && (Array.isArray(p.groups) || Array.isArray(p.rules))
}

function folderOf(path: string): string {
    const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
    return i < 0 ? "." : path.slice(0, i)
}

/** A profile from a file, with the folder its templateFile is read from. */
export function readCheckBodyProfile(path: string): CheckBodyProfileFile | { error: string } {
    const fs = typeof magerie !== "undefined" ? magerie.fs : undefined
    if (!fs) return { error: "no file system" }
    const text = fs.readFile(path)
    if (!text.ok) return { error: `could not read ${path}: ${text.error.message}` }
    try {
        const profile: unknown = JSON.parse(text.value)
        if (!isProfile(profile)) return { error: `${path} is not a Check Body profile: { profile, groups: [{ name, rules: [{ id, check }] }] }` }
        return { path, folder: folderOf(path), profile }
    } catch (e) {
        return { error: `${path} is not JSON: ${(e as Error).message}` }
    }
}

/** The stock profiles (assets/check-body), the example among them. */
export function listCheckBodyProfiles(): CheckBodyProfileFile[] {
    const fs = typeof magerie !== "undefined" ? magerie.fs : undefined
    if (!fs) return []
    const found = new Map<string, CheckBodyProfileFile>()
    for (const folder of templateFolders().map(f => f.replace(/skeleton-templates$/, "check-body")).concat(DIR)) {
        if (!fs.exists(folder)) continue
        const listed = fs.readDir(folder)
        if (!listed.ok) continue
        for (const entry of listed.value) {
            if (!entry.isFile || !entry.name.endsWith(".json") || found.has(entry.name)) continue
            const read = readCheckBodyProfile(entry.path)
            if (!("error" in read)) found.set(entry.name, read)
        }
    }
    return [...found.values()]
}

/** The skeleton templates a profile's rules name, by id: the stock one of
 *  that id, else the profile's templateFile (beside the profile) for its own
 *  template id. An id found nowhere is left out: its rules say "not checked". */
function templatesForProfile(profile: MeshCheckBodyProfile, folder?: string): Record<string, unknown> {
    const ids = new Set<string>()
    if (typeof profile.template === "string") ids.add(profile.template)
    const rules = [...(profile.rules ?? []), ...(profile.groups ?? []).flatMap(g => Array.isArray(g.rules) ? g.rules : [])]
    for (const rule of rules) if (typeof rule.template === "string") ids.add(rule.template)
    const out: Record<string, unknown> = {}
    const stock = listSkeletonTemplates()
    const fs = typeof magerie !== "undefined" ? magerie.fs : undefined
    for (const id of ids) {
        const own = stock.find(t => t.id === id)
        if (own) {
            out[id] = own
            continue
        }
        if (id !== profile.template || typeof profile.templateFile !== "string" || folder === undefined || !fs) continue
        const sep = fs.separator ?? "/"
        const path = /^([\\/]|[A-Za-z]:)/.test(profile.templateFile) ? profile.templateFile : `${folder}${sep}${profile.templateFile}`
        const text = fs.readFile(path)
        const read = text.ok ? parseSkeletonTemplate(id, text.value) : null
        if (read) out[id] = read
    }
    return out
}

/** The checkBody op for a profile, its templates filled. */
export function checkBodyOp(profile: MeshCheckBodyProfile, options: { folder?: string; body?: string; select?: string } = {}): Extract<MeshOp, { op: "checkBody" }> {
    return {
        op: "checkBody", profile, templates: templatesForProfile(profile, options.folder),
        ...(options.body ? { body: options.body } : {}), ...(options.select ? { select: options.select } : {}),
    }
}

/** The mesh measured against the profile (a read: the selection stays). */
export function checkBody(meshId: string, profile: MeshCheckBodyProfile, options: { folder?: string; body?: string } = {}): MeshCheckBodyReport | { error: string } {
    if (!magerie.mesh) return { error: "The mesh engine is unavailable." }
    const report = magerie.mesh.checkBody(meshId, profile, { templates: templatesForProfile(profile, options.folder), ...(options.body ? { body: options.body } : {}) })
    return report ?? { error: magerie.mesh.lastError() || "Check Body failed." }
}

/** The per-body keys a profile's targets use ({ m: 1.8, f: 1.7 }: m and f). */
export function profileBodies(profile: MeshCheckBodyProfile): string[] {
    const keys = new Set<string>()
    const rules = [...(profile.rules ?? []), ...(profile.groups ?? []).flatMap(g => Array.isArray(g.rules) ? g.rules : [])]
    for (const rule of rules)
        for (const value of Object.values(rule))
            if (value && typeof value === "object" && !Array.isArray(value) && Object.values(value).every(v => typeof v === "number"))
                if (["target", "max", "min"].some(k => rule[k] === value)) for (const k of Object.keys(value)) keys.add(k)
    return [...keys].sort()
}
