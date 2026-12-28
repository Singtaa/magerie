// conform_skeleton's request read into what conformForAgent takes: the
// template (a shipped id or a file), the map (a shipped id, a file, or the
// map itself) and where a proposal is written, every path under the media
// path policy (pathPolicy.ts).

import { listSkeletonMaps, listSkeletonTemplates, readSkeletonMapFile, readSkeletonTemplateFile } from "../mesh"
import type { SkeletonMap, SkeletonTemplate } from "../mesh"
import { access } from "./pathPolicy"
import type { ConformMeshRequest } from "./types"

export function resolveConformRequest(request: ConformMeshRequest):
    { template: SkeletonTemplate; map?: Pick<SkeletonMap, "joints" | "prefix" | "keep">; writeMap?: string } | { error: string } {
    const fail = (error: string) => ({ error })
    const readable = (path: string) => {
        const check = access(path, "read", { extensions: ["json"] })
        return check.ok && check.path ? { path: check.path } : { error: check.error ?? "Path not allowed." }
    }
    let template: SkeletonTemplate | undefined
    if (request.templateFile !== undefined) {
        const file = readable(request.templateFile)
        if ("error" in file) return fail(`templateFile: ${file.error}`)
        const read = readSkeletonTemplateFile(file.path)
        if ("error" in read) return fail(read.error)
        template = read.template
    } else {
        const asked = request.template ?? "humanoid"
        template = listSkeletonTemplates().find(t => t.id === asked)
        if (!template) return fail(`No skeleton template ${asked}: ${listSkeletonTemplates().map(t => t.id).join(", ")}`)
    }
    let map: Pick<SkeletonMap, "joints" | "prefix" | "keep"> | undefined
    if (request.mapFile !== undefined) {
        const file = readable(request.mapFile)
        if ("error" in file) return fail(`mapFile: ${file.error}`)
        const read = readSkeletonMapFile(file.path)
        if ("error" in read) return fail(read.error)
        map = read.map
    } else if (typeof request.map === "string") {
        map = listSkeletonMaps().find(m => m.id === request.map)
        if (!map) return fail(`No skeleton map ${request.map}: ${listSkeletonMaps().map(m => m.id).join(", ")}`)
    } else if (request.map !== undefined) {
        if (typeof request.map !== "object" || request.map === null || typeof request.map.joints !== "object") return fail("map: { joints: { template joint: body joint }, keep?, prefix? }")
        map = request.map
    }
    let writeMap: string | undefined
    if (request.writeMap !== undefined) {
        const check = access(request.writeMap, "write", { extensions: ["json"], replaces: "skeletonMap" })
        if (!check.ok || !check.path) return fail(`writeMap: ${check.error ?? "Path not allowed."}`)
        writeMap = check.path
    }
    return { template, map, writeMap }
}
