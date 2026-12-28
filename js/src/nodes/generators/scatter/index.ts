export { scatterNode, runScatterGPU } from "./definition"
// Shared with Splatter Circular, Particles and the script API, so the 16-float
// instance layout and the ID-colour contract agree by construction.
export {
    computeScatterPlacements, flattenScatterInstances, instanceColor,
    SCATTER_INSTANCE_FLOATS, SCATTER_MAX_COUNT, scatterKeepRand, scatterAtlasGrid,
    SCATTER_COUNT_ENTRY_MAX, scatterLayoutRecipe, scatterPlaceCentre,
} from "./core"
export type { ScatterLayoutRecipe, ScatterPlacement, ScatterPlacementParams } from "./types"
