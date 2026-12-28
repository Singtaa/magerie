// Our own .glb as another tool would hand it over: the same file without
// the "magerie" extras our import reads to bring faces of four corners or
// more and the welds back (src/core/mesh/MeshGltf.cpp WriteGlb). So a test
// of what an imported, triangulated model does starts from triangles.

/** `bytes` with every primitive's extras.magerie dropped, the JSON chunk re-laid. */
export function foreignGlb(bytes: ArrayBuffer): ArrayBuffer {
    const view = new DataView(bytes)
    const jsonLength = view.getUint32(12, true)
    let text = ""
    for (let i = 0; i < jsonLength; i++) text += String.fromCharCode(view.getUint8(20 + i))
    const gltf = JSON.parse(text) as { meshes?: Array<{ primitives: Array<{ extras?: Record<string, unknown> }> }> }
    for (const mesh of gltf.meshes ?? []) {
        for (const prim of mesh.primitives) {
            if (!prim.extras) continue
            delete prim.extras.magerie
            if (Object.keys(prim.extras).length === 0) delete prim.extras
        }
    }
    let json = JSON.stringify(gltf)
    while (json.length % 4 !== 0) json += " "
    const rest = new Uint8Array(bytes, 20 + jsonLength)
    const out = new Uint8Array(12 + 8 + json.length + rest.length)
    const o = new DataView(out.buffer)
    o.setUint32(0, 0x46546c67, true)
    o.setUint32(4, 2, true)
    o.setUint32(8, out.length, true)
    o.setUint32(12, json.length, true)
    o.setUint32(16, 0x4e4f534a, true)
    for (let i = 0; i < json.length; i++) out[20 + i] = json.charCodeAt(i)
    out.set(rest, 20 + json.length)
    return out.buffer
}
