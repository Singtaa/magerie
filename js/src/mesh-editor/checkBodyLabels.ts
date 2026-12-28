// Check Body's kinds as a modeller says them. A profile names a kind by its
// code name (src/core/mesh/checkbody); the panel shows these. A kind with no
// label here is one this build cannot measure: its row is greyed and the code
// name stays out of sight (the report an agent copies keeps it).

const LABELS: Record<string, string> = {
    height: "Height",
    grounded: "Feet on Ground",
    segmentAngle: "Limb Angle",
    bendAngle: "Bend Angle",
    twins: "Mirrored Vertices",
    centreLine: "Centre Line",
    faceTwins: "Mirrored Faces",
    weightTwins: "Mirrored Weights",
    oneSidedParts: "Parts on One Side",
    ngons: "Faces over 4 Sides",
    triangleShare: "Triangle Share",
    triangles: "Triangle Count",
    partTriangles: "Triangles per Part",
    bendTriangles: "Triangles at Bends",
    bendPoles: "Poles at Bends",
    openEdges: "Open Edges",
    nonManifold: "Shared Edges",
    doubledFaces: "Doubled Faces",
    tinyFaces: "Tiny Faces",
    nearPoints: "Unmerged Vertices",
    strayPoints: "Loose Vertices",
    flipped: "Flipped Faces",
    partsPresent: "Parts Present",
    partsAbsent: "Parts Absent",
    partsShown: "Parts Shown",
    partsHidden: "Parts Hidden",
    onlyParts: "Only These Parts",
    regionShare: "Triangles per Region",
    joints: "Joints",
    extraJoints: "Extra Joints",
    sockets: "Sockets",
    noWeightOn: "Joints without Weight",
    leafJoints: "End Joints",
    maxInfluences: "Joints per Vertex",
    maxWeight: "Heaviest Weight",
    weightsNormalised: "Weights Sum to 1",
    tinyWeights: "Tiny Weights",
    clips: "Clips",
    poseCheck: "Pose Check",
    uvRange: "UVs in Range",
}

/** The kind's plain name, or null for a kind this build has no check for. */
export function checkBodyLabel(kind: string): string | null {
    return LABELS[kind] ?? null
}

/** Every kind with a label: the test holds this against the native kinds. */
export const CHECK_BODY_LABELLED_KINDS: readonly string[] = Object.keys(LABELS)
