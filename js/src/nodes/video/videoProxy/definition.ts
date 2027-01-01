// Video Proxy Node Definition
// Source node for video files dropped on the board. References the file by
// external path + stable GUID (bytes are NEVER embedded in the .mage
// document — video files are too large; see js/src/video/README.md).
//
// The executor is pure and instant: it assembles a single-clip
// VideoCompositionDesc from probed params. All decode/playback runs in
// native sessions owned by downstream consumers (Video Monitor, Timeline,
// Exporter). Probing itself is async UI-side work
// (useGraphFileDrop / VideoProxyNode), cached into params so saved
// documents show badges without touching the file.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { VideoProxyParams } from "../../../video"
import { makeSingleClipDescriptor, findCachedProxy, embeddedProxyIsCurrent } from "../../../video"
import { ensureProxyExtracted } from "../proxyExtract"

export const videoProxyNode: NodeDefinition<"videoProxy"> = {
    type: "videoProxy",
    displayName: "Video Proxy",
    searchAliases: ["clip", "footage", "movie", "mp4", "import video"],
    description: "A video file on disk, played without copying it into the document",
    category: "INPUT",
    family: "video",
    capabilities: {
        sizing: { kind: "resizable" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
    },
    width: 240,
    height: 135,
    minWidth: 96,
    minHeight: 54,
    paramsVersion: 2,

    ports: {
        inputs: [],
        outputs: [
            { id: "out-video", name: "Video", type: "video" },
        ],
    },

    // Fully custom body (VideoProxyNode.tsx); no auto-generated controls.
    parameters: {},

    // v2 (#410 round 4): proxies moved from a shared cache (proxyPath) into the
    // document (proxyRef). Old shared-cache files may be evicted anytime, so we
    // drop the legacy fields; the user re-optimizes once.
    migrateParams(fromVersion: number, params: Record<string, unknown>) {
        if (fromVersion < 2) {
            delete params.proxyPath
            delete params.proxyFromCache
            params.proxyRef = ""
        }
        return params
    },

    getDefaultParams(): VideoProxyParams {
        return {
            sourcePath: "",
            sourceGuid: "",
            duration: 0,
            fps: 0,
            width: 0,
            height: 0,
            rotation: 0,
            hasAudio: false,
            codec: "",
            proxyKey: "",
            proxyRef: "",
            proxyEnabled: true,
            proxyHeight: 540,
        }
    },

    async execute(
        params: VideoProxyParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        // No source or not yet probed → nothing to compose.
        if (!params.sourcePath || params.duration <= 0) {
            return [{ portId: "out-video", output: { type: "empty" } }]
        }
        // LEGACY tolerant read (#415 rev): a doc saved during A1 may hold an
        // audio-flavored Video Proxy (external sourcePath, width == 0). Audio has
        // its own embedded node and params cannot migrate across node types, so
        // play it as one audio clip and nudge a recreate.
        if (params.width <= 0) {
            console.warn("[videoProxy] legacy audio Video Proxy; recreate as an Audio node")
            const legacy = makeSingleClipDescriptor(
                { path: params.sourcePath, guid: params.sourceGuid },
                { duration: params.duration, fps: params.fps, width: 0, height: 0, rotation: 0, hasAudio: true, codec: params.codec },
            )
            return [{ portId: "out-video", output: { type: "video", descriptor: legacy } }]
        }
        // The cached proxy (#1086): found by its key, "" when missing or stale
        // for the source (the node rebuilds it, and the app re-runs this node
        // when it lands). A LEGACY embedded proxy extracts to a temp file (once
        // per session), but one made by an older recipe only without the
        // source (#1536). Export paths ignore proxyPath entirely
        // (js/src/video/README.md).
        const cachedProxy = findCachedProxy(params.proxyKey ?? "", params.sourcePath) || undefined
        const embeddedProxy = () => params.proxyRef ? ensureProxyExtracted(context.readAsset, params.proxyRef) : undefined

        // UNRESOLVABLE SOURCE → EMPTY, at the graph level.
        // Video bytes never enter the .mage, so on another machine, or after
        // the footage moves, sourcePath means nothing here. The recipient gets
        // one quiet EMPTY node with a Relink affordance, and everything
        // downstream is empty too, not a chain of decode failures.
        //
        // A proxy is the exception: the cached one on this machine (the source
        // unplugged or moved, the cache still holding it), or a LEGACY one
        // embedded in the document. The fallback ignores `proxyEnabled`, which
        // is about editing performance, not a missing original. Export still reads originals, so an export
        // from a relink-less document takes the Exporter's empty path, not a
        // silently downscaled render.
        const sourceResolvable = typeof magerie !== "undefined" && magerie.fs
            ? magerie.fs.exists(params.sourcePath)
            : true   // no FS binding (unit tests): trust the params
        const proxyPath = params.proxyEnabled
            ? (cachedProxy ?? (sourceResolvable && !embeddedProxyIsCurrent() ? undefined : embeddedProxy()))
            : undefined
        const fallbackProxyPath = sourceResolvable
            ? undefined
            : (proxyPath ?? cachedProxy ?? embeddedProxy())
        // Transient (#936): the drive may mount, or the share come back, after
        // the document opens, so this empty is asked again on the retry waits.
        if (!sourceResolvable && !fallbackProxyPath) {
            return [{ portId: "out-video", output: { type: "empty" }, transient: true }]
        }

        const descriptor = makeSingleClipDescriptor(
            {
                path: sourceResolvable ? params.sourcePath : fallbackProxyPath!,
                guid: params.sourceGuid,
                proxyPath: sourceResolvable ? proxyPath : undefined,
            },
            {
                duration: params.duration,
                fps: params.fps,
                width: params.width,
                height: params.height,
                rotation: params.rotation,
                hasAudio: params.hasAudio,
                codec: params.codec,
            },
        )
        return [{ portId: "out-video", output: { type: "video", descriptor } }]
    },
}
