// Share — module entry point
//
// Client-side half of the magerie.com/share publishing space (#566).
// Re-exports only; see README.md for the shape of the system.

export {
    PUBLICATION_KINDS,
    ENABLED_PUBLICATION_KINDS,
    PUBLISH_VISIBILITIES,
    PUBLISH_LICENSES,
    type PublicationKind,
    type PublishVisibility,
    type PublishSource,
    type PublishTarget,
} from "./types"

export {
    NO_SOURCE,
    setPublishSourceProvider,
    listPublishSources,
    subscribePublishSources,
    notifyPublishSourcesChanged,
    kindFromAssetType,
    buildSourceOptions,
    findPublishSource,
    resolvePublishTarget,
    nextAutofillTitle,
} from "./publishSource"

export { SHARE_PAUSED, SHARE_PAUSED_MESSAGE, isSharePaused } from "./paused"

export { setShareAuthToken, isShareAuthed, uploadBlob, createPublication, normalizeTags, publish } from "./client"

// Re-exported so publish consumers get the backend target from the same place
// as the client itself (canonical definition: js/src/api-target.ts).
export { API_TARGET, API_BASE, isProductionApi, apiTargetLabel, type ApiTarget } from "../api-target"
export type { PublishRequest, PublishedItem, PublishPayload, ShareResult, ShareError, ShareHttpOptions, ShareHttpResponse } from "./types"
