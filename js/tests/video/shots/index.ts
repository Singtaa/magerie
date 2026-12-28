// Shot registry. One entry per clip; selected at record time by MAGERIE_SHOT.
//
// Adding a clip: write ./<name>.ts exporting a Shot, register it here, run
// MAGERIE_SHOT=<name>. The recorder needs no changes.

import { addAGlowShot } from "./add-a-glow"
import { repeatingPatternShot } from "./make-a-repeating-pattern"
import { strokeFeelShot } from "./stroke-feel"
import { nodeGraphShot } from "./node-graph"
import { generatorsShot } from "./generators"
import { filtersShot } from "./filters"
import { gameFrameShot } from "./make-a-game-frame"
import { framesStatesShot } from "./frames-states"
import { watercolorWashShot } from "./paint-a-watercolor-wash"
import { paintingShot } from "./painting"
import { selectionShot } from "./selection"
import { gettingStartedShot } from "./getting-started"
import { retouchShot } from "./retouch"
import { videoShot } from "./video"
import { brushesShot } from "./brushes"
import { animationShot } from "./animation"
import { subgraphsShot } from "./subgraphs"
import { paintingQuickshapeShot } from "./painting-quickshape"
import { filesShot } from "./files"
import { codeNodesShot } from "./code-nodes"
import { timelapseShot } from "./timelapse"
import { flipbookShot } from "./animation-flipbook"
import { materialsShot } from "./materials"
import { framesShot } from "./frames"
import type { Shot } from "../types"

export const SHOTS: Record<string, Shot> = {
    [addAGlowShot.name]: addAGlowShot,
    [repeatingPatternShot.name]: repeatingPatternShot,
    [strokeFeelShot.name]: strokeFeelShot,
    [nodeGraphShot.name]: nodeGraphShot,
    [generatorsShot.name]: generatorsShot,
    [filtersShot.name]: filtersShot,
    [gameFrameShot.name]: gameFrameShot,
    [framesStatesShot.name]: framesStatesShot,
    [watercolorWashShot.name]: watercolorWashShot,
    [paintingShot.name]: paintingShot,
    [selectionShot.name]: selectionShot,
    [gettingStartedShot.name]: gettingStartedShot,
    [retouchShot.name]: retouchShot,
    [videoShot.name]: videoShot,
    [brushesShot.name]: brushesShot,
    [animationShot.name]: animationShot,
    [subgraphsShot.name]: subgraphsShot,
    [paintingQuickshapeShot.name]: paintingQuickshapeShot,
    [filesShot.name]: filesShot,
    [codeNodesShot.name]: codeNodesShot,
    [timelapseShot.name]: timelapseShot,
    [flipbookShot.name]: flipbookShot,
    [materialsShot.name]: materialsShot,
    [framesShot.name]: framesShot,
}

export const DEFAULT_SHOT = addAGlowShot.name
