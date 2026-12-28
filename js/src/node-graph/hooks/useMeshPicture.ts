// A mesh drawn into a texture its preview owns, shown by one Image. The Mesh
// node's body and a mesh-building node's preview both draw this way.
//
// Playback calls no React listeners (PlaybackStore.update), so a tick that
// moved the node's pictures draws here and goes straight onto the Image.
// Waiting for React would leave the model on pictures the pipeline has
// since released: it stops moving, then draws grey.

import { useCallback, useEffect, useId, useRef, useState } from "react"
import type { PlaybackSnapshot, PlaybackStore } from "../../pipeline"

export interface MeshPicture {
    /** The Image's texture as React has it; a tick's replaces it natively. */
    texture: string | null
    /** Draws the mesh again; `albedo` stands in for the node's own. */
    draw: (albedo?: string) => void
}

/** What of a node's output its model wears: moves when any picture does. */
function wornKey(snapshot: PlaybackSnapshot, nodeId: string): string {
    return [
        snapshot.nodeOutputTextures.get(nodeId), snapshot.nodeOutputRevisions.get(nodeId),
        snapshot.nodeMeshSlotTextures.get(nodeId), snapshot.nodeMeshGlowTextures.get(nodeId),
    ].join("|")
}

/** `render` draws the mesh with the pictures the store holds now and returns
 *  a texture this hook then owns. */
export function useMeshPicture(imageTestID: string, nodeId: string, store: PlaybackStore | undefined, render: (albedo?: string) => string | null): MeshPicture {
    const [texture, setTexture] = useState<string | null>(null)
    const renderRef = useRef(render)
    renderRef.current = render
    const drawnRef = useRef("")
    // The last tick's picture, on the Image in place of React's.
    const tickRef = useRef<string | null>(null)
    const dropTick = () => {
        if (tickRef.current !== null) magerie.gpu?.releaseTexture(tickRef.current)
        tickRef.current = null
    }

    const draw = useCallback((albedo?: string) => {
        if (store) drawnRef.current = wornKey(store.getSnapshot(), nodeId)
        setTexture(renderRef.current(albedo))
    }, [store, nodeId])

    const bindingId = useId()
    useEffect(() => {
        if (!store) return
        return store.registerNativeBinding(`mesh-picture-${bindingId}`, (snapshot) => {
            const worn = wornKey(snapshot, nodeId)
            if (worn === drawnRef.current) return
            drawnRef.current = worn
            const next = renderRef.current()
            const image = next !== null ? magerie.findElementByTestId(imageTestID) as unknown as { setTextureId: (id: string) => void } | null : null
            if (!image) {
                setTexture(next)
                return
            }
            image.setTextureId(next!)
            dropTick()
            tickRef.current = next
        })
    }, [store, nodeId, imageTestID, bindingId])

    // The previous texture goes after the commit that shows the next one.
    useEffect(() => {
        dropTick()
        if (texture === null) return
        return () => { magerie.gpu?.releaseTexture(texture) }
    }, [texture])
    useEffect(() => dropTick, [])

    return { texture, draw }
}
