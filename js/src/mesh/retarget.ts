import type { MeshRetargetProfile } from "../magerie"
import { meshForNode } from "./meshDirectory"
import { listSkeletonTemplates } from "./skeletonTemplates"

export function retargetClip(target: string, profile: MeshRetargetProfile, mode: "inspect" | "preview" | "apply") {
    const mesh = magerie.mesh
    if (!mesh || !profile.sourceNode) return { error: "Choose a source Mesh node." }
    const source = meshForNode(profile.sourceNode)
    if (source === null) return { error: "The source mesh is unavailable." }
    const template = profile.template ?? listSkeletonTemplates().find(t => t.id === "humanoid")
    if (!template) return { error: "The Humanoid chain template is unavailable." }
    const report = mesh.retargetClip(target, source, { ...profile, template, mode })
    return report ? { report } : { error: mesh.lastError() || "The clip could not be retargeted." }
}
