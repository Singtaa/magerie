// The title bar's board path: the breadcrumbs inside a subgraph, and the
// rename popovers (the subgraph's from its last crumb, the main board's from
// the document name at the root). App spreads these props into the title bar.
import React from "react"
import type { TitleBarProps } from "../panels"
import { MainBoardPopover } from "./MainBoardPopover"
import { SubgraphPopover } from "./SubgraphPopover"
import type { UseSubgraphNavigationResult } from "./types"
import { WORKING_SCALE_LABELS } from "../pipeline"
import type { WorkingScale } from "../pipeline"

type BoardPath = Pick<UseSubgraphNavigationResult,
    "subgraphPath" | "showSubgraphPopover" | "setShowSubgraphPopover" | "showMainBoardPopover" | "setShowMainBoardPopover" | "exitSubgraph" | "renameSubgraph">

type BoardPathProps = Pick<TitleBarProps, "breadcrumbs" | "subgraphPopover" | "onDocumentNamePress" | "mainBoardPopover" | "onClosePopover">

/** Beside the document name while the board works below Full ("Half size"),
 *  so a soft picture never reads as a fault. */
export function workingSizeStatus(scale: WorkingScale): string | undefined {
    return scale === 1 ? undefined : `${WORKING_SCALE_LABELS[scale]} size`
}

export function boardPathTitleBar(
    nav: BoardPath,
    documentName: string,
    onRenameMainBoard: (name: string) => void,
    workingSize: { workingScale: WorkingScale; setWorkingScale: (scale: WorkingScale) => void },
): BoardPathProps {
    const { subgraphPath, setShowSubgraphPopover, setShowMainBoardPopover, exitSubgraph } = nav
    const inside = subgraphPath.length > 0
    return {
        breadcrumbs: inside ? [
            { label: documentName, onClick: () => { setShowSubgraphPopover(false); exitSubgraph(0) } },
            ...subgraphPath.map((frame, i) => ({
                label: frame.label,
                onClick: i === subgraphPath.length - 1
                    ? () => setShowSubgraphPopover(prev => !prev)
                    : () => { setShowSubgraphPopover(false); exitSubgraph(i + 1) },
            })),
        ] : undefined,
        subgraphPopover: nav.showSubgraphPopover && inside ? (
            <SubgraphPopover
                name={subgraphPath[subgraphPath.length - 1].label}
                onRename={nav.renameSubgraph}
                onClose={() => setShowSubgraphPopover(false)}
            />
        ) : undefined,
        onDocumentNamePress: inside ? undefined : () => setShowMainBoardPopover(prev => !prev),
        mainBoardPopover: nav.showMainBoardPopover && !inside ? (
            <MainBoardPopover
                name={documentName}
                onRename={onRenameMainBoard}
                workingScale={workingSize.workingScale}
                onWorkingScaleChange={workingSize.setWorkingScale}
                onClose={() => setShowMainBoardPopover(false)}
            />
        ) : undefined,
        onClosePopover: () => {
            setShowSubgraphPopover(false)
            setShowMainBoardPopover(false)
        },
    }
}
