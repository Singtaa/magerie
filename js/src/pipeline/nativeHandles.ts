// Native handles a port output may carry besides a texture (NodePortOutput
// handleKind / handleId), and how each kind is released when the pipeline
// evicts the entry that held it (docs/design/3d-mesh.md section 6). A new
// kind (curves, point clouds, volumes) adds one row.

const RELEASE: Record<string, (id: string) => void> = {
    mesh: id => { magerie.mesh?.releaseSnapshot(id) },
}

/** Releases the references an evicted cache entry held: its texture and
 *  its native handle. Without it every eviction leaks. An unknown handle
 *  kind is reported, never silently kept. */
export function releaseEvictedOutput(
    event: { textureId?: string; handleKind?: string; handleId?: string },
    gpu: { releaseTexture(id: string): void } | undefined,
): void {
    if (event.textureId && gpu) gpu.releaseTexture(event.textureId)
    if (!event.handleKind || !event.handleId) return
    const release = RELEASE[event.handleKind]
    if (release) release(event.handleId)
    else console.warn(`pipeline: no release for native handle kind "${event.handleKind}" (${event.handleId})`)
}
