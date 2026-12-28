// The 3D editor (docs/design/3d-mesh.md section 9): a Mesh node opened over
// the board. The rest of the app reaches this folder through this file only.

export { useMeshEditor } from "./useMeshEditor"
export { MeshEditor } from "./MeshEditor"
export { MESH_EDITOR_MOTION_MS } from "./editorShell"
export { useMeshEditorTitleBar } from "./MeshEditorTitleBar"
export { registerMeshEditorKeys } from "./meshKeys"
export { addUVLayoutToPicture, slotPaintTarget, slotPictureName, paintTargetProblem } from "./uvLayout"
export { boardModelPaint } from "./useModelPaint"
export { clearMeshCopy } from "./useMeshCopies"
export { meshCommand, replayMeshCommand } from "./meshCommands"
export { checkBodyLabel, CHECK_BODY_LABELLED_KINDS } from "./checkBodyLabels"
export type {
    EditorKind, MeshEditMode, MeshEditTool, MeshEditorSession, MeshEditorClosing, MeshEditorController, UseMeshEditorOptions, MeshEditorProps,
    MeshEditorTitleBarContent, MeshEditorTitleBarOptions, MeshEditorBoard, MeshImagePlanes, UVLayoutTarget, UVLayoutResult, MeshModelPaint,
} from "./types"
