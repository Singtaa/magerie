// Live levels park a raw viewport on their frame when the user goes deeper
// (SubgraphFrame.viewport, this window's pixels). Levels restored from a file
// carry a saved view instead (SubgraphFrame.view, window-size independent).
// Both read back as a view, converted on the live board.

import type { BoardView, DocumentHandle, DocumentWorkspace, SavedSubgraphLevel } from "../document"
import { parseBoardView, parseSubgraphPath } from "../document"
import { getSubgraphActionBar, loadSubgraphInternalGraph } from "../node-graph"
import type { Graph } from "../node-graph"
import { createEmptyActionBar } from "../action-bar"
import type { ActionBarData } from "../action-bar"
import type { SubgraphFrame, BoardViewSource, RestoredSubgraphPath } from "./types"

/** A parked level's view: its own viewport converted on the live board, else
 *  the view it was restored with, else none (it fits). */
function frameView(frame: SubgraphFrame, board: BoardViewSource): BoardView | undefined {
    return frame.viewport ? board.getBoardView(frame.viewport) : frame.view
}

/** The Main Board's view. Inside a subgraph it is the one parked on the path.
 *  Undefined without a board: keep what the file has. */
export function rootBoardView(path: SubgraphFrame[], board: BoardViewSource | null): BoardView | undefined {
    if (!board) return undefined
    return path.length === 0 ? board.getBoardView() : frameView(path[0], board)
}

/** The subgraph path to save, each level with its interior's view: the
 *  deepest is the board on screen, the others are parked on the next frame.
 *  Empty on the Main Board. Undefined without a board: keep what the file has. */
export function savedSubgraphPath(path: SubgraphFrame[], board: BoardViewSource | null): SavedSubgraphLevel[] | undefined {
    if (!board) return undefined
    return path.map((frame, i) => {
        const view = i === path.length - 1 ? board.getBoardView() : frameView(path[i + 1], board)
        return view ? { nodeId: frame.nodeId, view } : { nodeId: frame.nodeId }
    })
}

/** Write the board position into the document's workspace. An undefined part
 *  is unknown and keeps what the file has; an empty path clears a saved one
 *  (the user is back on the Main Board). */
export function writeBoardPosition(
    handle: DocumentHandle,
    view: BoardView | undefined,
    subgraphPath: SavedSubgraphLevel[] | undefined,
): void {
    if (!view && !subgraphPath) return
    const workspace: DocumentWorkspace = { ...(handle.document.workspace ?? {}) }
    if (view) workspace.view = view
    if (subgraphPath) {
        if (subgraphPath.length > 0) workspace.subgraphPath = subgraphPath
        else delete workspace.subgraphPath
    }
    handle.updateWorkspace(workspace)
}

/** The crash backup's position. Its archive starts empty, so where the board
 *  cannot tell (none mounted: a document just swapped in, its board not yet
 *  up), it takes the open document's, the one that board is about to show
 *  (#1029: a restore's backup wrote the outgoing board's 0,0,1). */
export function writeBackupBoardPosition(
    handle: DocumentHandle,
    open: DocumentWorkspace | undefined,
    view: BoardView | undefined,
    subgraphPath: SavedSubgraphLevel[] | undefined,
): void {
    writeBoardPosition(handle, view ?? parseBoardView(open?.view), subgraphPath ?? parseSubgraphPath(open?.subgraphPath))
}

/** Walk a saved path down from the root graph. A level whose subgraph is gone
 *  (deleted, or no longer a subgraph) ends the walk: the user lands on the
 *  deepest level that still exists. Undefined: nothing to enter, stay on the
 *  Main Board. Ids, not labels, so a renamed subgraph is still found. */
export function restoreSubgraphFrames(
    rootGraph: Graph,
    rootActionBar: ActionBarData,
    levels: SavedSubgraphLevel[],
    rootView: BoardView | undefined,
): RestoredSubgraphPath | undefined {
    const frames: SubgraphFrame[] = []
    let graph = rootGraph
    let actionBar = rootActionBar
    for (let i = 0; i < levels.length; i++) {
        const node = graph.nodes.find(n => n.id === levels[i].nodeId && n.type === "subgraph")
        if (!node) break
        frames.push({
            nodeId: node.id,
            label: node.label || "Subgraph",
            graph,
            view: i === 0 ? rootView : levels[i - 1].view,
            actionBar,
        })
        graph = loadSubgraphInternalGraph(node)
        actionBar = getSubgraphActionBar(node) ?? createEmptyActionBar()
    }
    if (frames.length === 0) return undefined
    return { frames, graph, actionBar, view: levels[frames.length - 1].view }
}
