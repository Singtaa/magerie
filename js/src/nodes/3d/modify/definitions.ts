// The six Modifiers (docs/design/painted-textures.md 3): Bevel, Subdivide,
// Displace, Damage, Decimate and UV Project. Each is a mesh through one or
// two op records (src/core/mesh/MeshModify.h, MeshModeling.cpp's bevel,
// MeshOps' uv and pack).

import { defineModifier } from "./modifier"
import { meshSetMaterialNode } from "./setMaterial"
import type { MeshNormalsParams } from "../../../node-types"
import type { MeshOp } from "../../../magerie"

export const meshBevelNode = defineModifier({
    type: "meshBevel",
    displayName: "Bevel",
    description: "Cuts the mesh's sharp edges back into a chamfer.",
    searchAliases: ["chamfer", "bevel edges", "round edges"],
    parameters: {
        width: {
            type: "slider", label: "Width", unit: "m",
            description: "How far each edge is cut back. About a tenth of the block's thickness reads as a chunky hand-painted bevel.",
            default: 0.1, min: 0.001, max: 1, step: 0.001, allowUnbounded: "above",
        },
        angle: {
            type: "slider", label: "Angle", unit: "°",
            description: "Edges whose faces meet more sharply than this are bevelled. 30 takes every corner of a box and leaves smooth curves alone.",
            default: 30, min: 1, max: 179, step: 1,
        },
        vary: {
            type: "slider", label: "Vary", display: "percent",
            description: "How far the cut wanders from Width, corner by corner, so a bevel widens and narrows along its edge. 0 is even, the way a machine cuts; 30 to 50% reads hand-made.",
            default: 0, min: 0, max: 0.9, step: 0.01,
        },
        seed: {
            type: "number", label: "Seed",
            description: "Changes which corners cut wide and which narrow. Same seed, same bevel.",
            default: 1,
        },
    },
    defaults: { width: 0.1, angle: 30, vary: 0, seed: 1 },
    ops: p => [{ op: "bevel", angle: p.angle, width: p.width, vary: p.vary, seed: p.seed }],
})

const meshSubdivideNode = defineModifier({
    type: "meshSubdivide",
    displayName: "Subdivide",
    description: "Splits every face into four, Levels times; Smooth rounds the shape as it goes.",
    searchAliases: ["subdivision surface", "subsurf", "catmull clark", "smooth", "dense", "high poly", "remesh"],
    parameters: {
        levels: {
            type: "slider", label: "Levels",
            description: "How many times every face splits in four. Each level is four times the faces: 4 or 5 makes a mesh dense enough to carry damage.",
            default: 2, min: 0, max: 5, step: 1,
        },
        smooth: {
            type: "toggle", label: "Smooth",
            description: "On: the shape rounds as it splits (Catmull-Clark), so a bevelled box becomes a soft one. Off: the shape stays exactly as it was, only denser.",
            default: true,
        },
    },
    defaults: { levels: 2, smooth: true },
    ops: p => [{ op: "subdivideSurface", levels: p.levels, smooth: p.smooth }],
})

const meshDisplaceNode = defineModifier({
    type: "meshDisplace",
    displayName: "Displace",
    description: "Pushes every point in or out along the surface by 3D noise: uneven faces, a wobbly bevel.",
    searchAliases: ["noise", "lumpy", "uneven", "wobble", "deform"],
    parameters: {
        amount: {
            type: "slider", label: "Amount", unit: "m",
            description: "The farthest a point moves, in or out. 2 to 3 cm on a 1 m block reads as worn stone; more reads as a rock.",
            default: 0.025, min: 0, max: 0.5, step: 0.001, allowUnbounded: "above",
        },
        size: {
            type: "slider", label: "Size", unit: "m",
            description: "How far apart the bumps are. About the block's own size gives a few broad swells a face.",
            default: 1.1, min: 0.01, max: 10, step: 0.01, allowUnbounded: "above",
        },
        detail: {
            type: "slider", label: "Detail",
            description: "Layers of finer noise on top, each half the size and half as strong. 2 keeps it broad; 5 adds grit.",
            default: 2, min: 1, max: 8, step: 1,
        },
        seed: {
            type: "number", label: "Seed",
            description: "Changes which bumps you get. Same seed, same result.",
            default: 1,
        },
    },
    defaults: { amount: 0.025, size: 1.1, detail: 2, seed: 1 },
    ops: p => [{ op: "displace", amount: p.amount, size: p.size, detail: p.detail, seed: p.seed }],
})

export const meshDamageNode = defineModifier({
    type: "meshDamage",
    displayName: "Damage",
    description: "Knocks corners off and presses shallow dents in, softly.",
    searchAliases: ["one click damage", "chip", "knock", "dent", "wear", "worn", "broken corner"],
    parameters: {
        corners: {
            type: "slider", label: "Corners",
            description: "How many of the box's eight corners are knocked off. Top corners are three times as likely.",
            default: 2, min: 0, max: 8, step: 1,
        },
        depth: {
            type: "slider", label: "Depth", unit: "m",
            description: "How far in a knocked corner is cut, from the corner. About a fifth of the block's thickness reads as a chip; half as a broken corner.",
            default: 0.22, min: 0, max: 2, step: 0.01, allowUnbounded: "above",
        },
        dents: {
            type: "slider", label: "Dents",
            description: "How many shallow dents are pressed into the top and front faces.",
            default: 2, min: 0, max: 8, step: 1,
        },
        dentSize: {
            type: "slider", label: "Dent Size", unit: "m",
            description: "How wide a dent is. Broad (30 to 45 cm on a 1 m block) paints as a soft hollow; small ones paint as dark blots.",
            default: 0.375, min: 0.01, max: 2, step: 0.005, allowUnbounded: "above",
        },
        dentDepth: {
            type: "slider", label: "Dent Depth", unit: "m",
            description: "How deep a dent goes. 1 to 2.5 cm keeps it shallow.",
            default: 0.018, min: 0, max: 0.5, step: 0.001, allowUnbounded: "above",
        },
        softness: {
            type: "slider", label: "Softness", unit: "m",
            description: "How gently a cut or a dent blends into the face around it. 0 is a hard line.",
            default: 0.09, min: 0, max: 0.5, step: 0.005, allowUnbounded: "above",
        },
        lean: {
            type: "slider", label: "Lean", unit: "m",
            description: "How far each face tilts off true, measured at its edge, every face its own way, so the block stops looking machined. 1 to 3 cm on a 1 m block.",
            default: 0, min: 0, max: 0.2, step: 0.001, allowUnbounded: "above",
        },
        seed: {
            type: "number", label: "Seed",
            description: "Changes which corners break, where the dents fall and which way each face leans. Same seed, same result.",
            default: 1,
        },
    },
    defaults: { corners: 2, depth: 0.22, dents: 2, dentSize: 0.375, dentDepth: 0.018, softness: 0.09, lean: 0, seed: 1 },
    ops: p => [{ op: "damage", corners: p.corners, depth: p.depth, dents: p.dents, dentSize: p.dentSize, dentDepth: p.dentDepth, softness: p.softness, lean: p.lean, seed: p.seed }],
})

export const meshDecimateNode = defineModifier({
    type: "meshDecimate",
    displayName: "Decimate",
    description: "Cuts the mesh down to a triangle budget, removing what shows least first.",
    searchAliases: ["reduce", "low poly", "lod", "simplify", "triangle budget", "polycount"],
    parameters: {
        triangles: {
            type: "slider", label: "Triangles",
            description: "How many triangles are left. 44 holds a block's chamfered edges; under 30 the bevel starts to go.",
            default: 44, min: 4, max: 5000, step: 1, allowUnbounded: "above",
            // Linear, a point of track was 25 triangles of the default 44.
            curve: "log",
        },
    },
    defaults: { triangles: 44 },
    ops: p => [{ op: "decimate", triangles: p.triangles }],
})

export const meshUVProjectNode = defineModifier({
    type: "meshUVProject",
    displayName: "UV Project",
    description: "Lays the UVs out by projection and packs them, every hard edge an island's edge.",
    searchAliases: ["uv", "unwrap", "box mapping", "cube projection", "cylinder projection", "atlas"],
    parameters: {
        projection: {
            type: "select", label: "Projection",
            description: "Box: each face takes the side of a box it faces, one island a side (blocks, crates, walls). Cylinder: wrapped round the up axis (posts, barrels).",
            default: "box",
            options: [
                { label: "Box", value: "box" },
                { label: "Cylinder", value: "cylinder" },
            ],
        },
    },
    defaults: { projection: "box" },
    keepsLook: false,
    ops: p => [p.projection === "cylinder" ? { op: "uv", projection: "cylinder" } : { op: "uv", projection: "box" }, { op: "pack", margin: 0.02, hard: true }],
})

/** A Normals node's one op. */
export function normalsOps(p: MeshNormalsParams): MeshOp[] {
    if (p.mode === "radiate") return [{ op: "normals", mode: "radiate", offset: [0, p.from, 0], blend: p.blend, lift: p.lift }]
    if (p.mode === "lean") return [{ op: "normals", mode: "lean", direction: NORMALS_DIRECTIONS[p.direction] ?? [0, 1, 0], blend: p.blend }]
    if (p.mode === "angle") return [{ op: "normals", mode: "angle", angle: p.angle }]
    return [{ op: "normals", mode: "clear" }]
}

const NORMALS_DIRECTIONS: Record<MeshNormalsParams["direction"], [number, number, number]> = { up: [0, 1, 0], down: [0, -1, 0], front: [0, 0, 1], back: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0] }

export const meshNormalsNode = defineModifier({
    type: "meshNormals",
    displayName: "Normals",
    description: "Bends the normals so the mesh lights as a rounder shape: leaf cards light as one ball.",
    searchAliases: ["vertex normals", "shading", "radiate", "foliage", "leaf cards", "bend normals", "smooth normals"],
    parameters: {
        mode: {
            type: "select", label: "Mode",
            description: "Radiate: every normal points out from one point, so the mesh lights as a ball round it (bushes, tree crowns). Lean: every normal turns toward one direction. By Angle: corners smooth across faces that meet gently. Clear: back to the normals the faces give.",
            default: "radiate",
            options: [
                { label: "Radiate", value: "radiate" },
                { label: "Lean", value: "lean" },
                { label: "By Angle", value: "angle" },
                { label: "Clear", value: "clear" },
            ],
        },
        from: {
            type: "slider", label: "From", unit: "m",
            description: "Where Radiate's point sits: this far above the mesh's middle, or below it under 0. A point below a crown's middle lights it as a dome, brighter on top.",
            default: 0, min: -5, max: 5, step: 0.01, allowUnbounded: true,
            visibleWhen: { param: "mode", values: ["radiate"] },
        },
        direction: {
            type: "select", label: "Direction",
            description: "Which way Lean turns the normals. Up brightens what faces the sky.",
            default: "up",
            options: [
                { label: "Up", value: "up" }, { label: "Down", value: "down" },
                { label: "Front", value: "front" }, { label: "Back", value: "back" },
                { label: "Left", value: "left" }, { label: "Right", value: "right" },
            ],
            visibleWhen: { param: "mode", values: ["lean"] },
        },
        blend: {
            type: "slider", label: "Blend", display: "percent",
            description: "How far the normals turn. 100% is all the way; around 60% keeps a little of each face's own light.",
            default: 1, min: 0, max: 1, step: 0.01,
            visibleWhen: { param: "mode", values: ["radiate", "lean"] },
        },
        lift: {
            type: "slider", label: "Lift",
            description: "Tips Radiate's normals up as well, so the whole mesh lights a little more from above. 0 is none; 0.3 is a clear lift.",
            default: 0, min: -1, max: 1, step: 0.01, allowUnbounded: true,
            visibleWhen: { param: "mode", values: ["radiate"] },
        },
        angle: {
            type: "slider", label: "Angle", unit: "°",
            description: "By Angle smooths across faces that meet within this angle and keeps sharper edges. 30 keeps a box's corners hard.",
            default: 30, min: 0, max: 180, step: 1,
            visibleWhen: { param: "mode", values: ["angle"] },
        },
    },
    defaults: { mode: "radiate", from: 0, direction: "up", blend: 1, lift: 0, angle: 30 },
    ops: normalsOps,
})

export const MODIFIER_NODES = [meshBevelNode, meshSubdivideNode, meshDisplaceNode, meshDamageNode, meshDecimateNode, meshUVProjectNode, meshNormalsNode, meshSetMaterialNode] as const
