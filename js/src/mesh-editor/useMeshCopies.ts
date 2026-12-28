// Duplicate, Copy and Paste in the 3D editor, on Command C, Command V and
// Command D. A copy is a thing of its own: each submesh's copy is a
// new submesh named after it ("Cube" gives "Cube 2"), the selection, in Face
// Mode, ready to move, all one undo step. They work on whole faces: from
// Vertex or Edge Mode the faces the selection covers, from Object Mode the
// whole mesh. Copy keeps the faces (mesh.pieceBytes: no skeleton, no
// weights) for this session, so a paste lands in any Mesh or Skeleton node's
// mesh; it stands where it was copied from.

import type React from "react"
import { flushSync } from "../reconciler"
import { useMeshKey } from "./meshKeys"
import type { MeshEditorController } from "./types"

/** The last Copy: the piece's .mmesh bytes in base64, as join takes it. */
let copied: string | null = null

/** Forgets the last Copy (tests). */
export function clearMeshCopy(): void {
    copied = null
}

interface MeshCopiesOptions {
    editorRef: React.MutableRefObject<MeshEditorController>
    nodeId: string
    meshId: string
    /** The keys pass while the camera moves. */
    still: () => boolean
    notice: (text: string) => void
}

/** Binds Cmd+D, Cmd+C and Cmd+V while the editor is up. */
export function useMeshCopies({ editorRef, nodeId, meshId, still, notice }: MeshCopiesOptions): void {
    // Face Mode first, its own selection step (as Add Shape does), so the
    // selection is whole faces; Object Mode's selected object is every face.
    const toFaces = (): boolean => {
        const editor = editorRef.current
        const view = editor.viewRef.current
        if (!view) return false
        if (editor.mode === "object") {
            if (!(view.viewState()?.objectSelected ?? false)) return false
            flushSync(() => editor.setMode("face"))
            view.selectBy("all")
        } else if (editor.mode !== "face") {
            flushSync(() => editor.setMode("face"))
        }
        return (view.viewState()?.selected.length ?? 0) > 0
    }
    // The copy is the selection: with the Select or a paint tool up, Move
    // takes it, so the next drag moves it.
    const readyToMove = () => {
        const editor = editorRef.current
        if (editor.tool !== "move" && editor.tool !== "rotate" && editor.tool !== "scale") editor.setTool("move")
    }

    useMeshKey("mesh.op.duplicate", () => {
        if (!toFaces()) {
            notice("Select something to duplicate")
            return
        }
        if (editorRef.current.viewRef.current?.runOp("duplicate", "part")) readyToMove()
    }, { when: still })

    useMeshKey("mesh.copy", () => {
        if (!toFaces()) {
            notice("Select something to copy")
            return
        }
        const bytes = magerie.mesh?.pieceBytes(meshId) ?? null
        if (!bytes) return
        copied = magerie.crypto.base64Encode(bytes)
        const faces = editorRef.current.viewRef.current?.viewState()?.selected.length ?? 0
        notice(faces === 1 ? "Copied 1 face" : `Copied ${faces} faces`)
    }, { when: still })

    useMeshKey("mesh.paste", () => {
        if (copied === null) {
            notice("Nothing copied yet: Cmd+C copies the selection")
            return
        }
        const editor = editorRef.current
        if (editor.mode !== "face") flushSync(() => editor.setMode("face"))
        const ran = editor.runOnNodes([nodeId], { op: "join", data: copied, part: "new" })
        if (ran.error !== undefined) {
            notice(ran.error)
            return
        }
        editor.viewRef.current?.noteSelection()
        readyToMove()
    }, { when: still })
}
