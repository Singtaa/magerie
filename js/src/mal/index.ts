// Magerie Asset Library — public surface
//
// MAL is a curated, read-only set of brushes / images / subgraphs that
// ships bundled with the app. See README.md for the architecture.

export { loadMal, resolveMalWritePath } from "./loader"

export { buildMalRegistry } from "./registry"

export { seedMalIfMissing } from "./seed"

export { MAL_PRESET_PREFIX, MAL_BRUSH_CATEGORY } from "./brushes"

export { MalProvider, useMalOptional } from "./MalProvider"
export type { MalProviderProps } from "./MalProvider"

export {
    getMalSingleton,
    getMalSingletonError,
} from "./singleton"

export type { MalAssetType, MalAssetMeta, MalRegistry, LoadMalOptions, LoadMalResult, LoadMalSuccess, LoadMalFailure, MalContextValue } from "./types"

// Self-register with the polymorphic library access layer (#316 — the
// registration direction keeps library/ below mal/ in the import DAG).
import { registerLibraryProviders } from "../library"
import { getMalSingleton as _getMalForRegistration } from "./singleton"
registerLibraryProviders({ getMal: _getMalForRegistration })
