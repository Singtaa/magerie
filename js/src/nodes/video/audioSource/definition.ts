// Source node for dropped audio files. Unlike Video Proxy (huge files,
// external path), audio is small, so the bytes are EMBEDDED in the .mage
// (assetRef = assets/<id>).
//
// The executor is pure: it extracts the bytes to a temp file on first use
// (native decoders take paths only) and emits one audio-kind clip.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { AudioSourceParams, VideoCompositionDesc } from "../../../video"
import { ensureAssetExtracted } from "../proxyExtract"

/** From the probed codec. AVFoundation sniffs content; the extension is a
 *  hint. */
function audioExtension(codec: string): string {
    const c = codec.toLowerCase()
    if (c.includes("mp3")) return ".mp3"
    if (c.includes("lpcm") || c.includes("wav")) return ".wav"
    return ".m4a"  // aac / alac / default
}

export const audioSourceNode: NodeDefinition<"audioSource"> = {
    type: "audioSource",
    // Type id stays "audioSource" for saved-doc compat.
    displayName: "Audio Source",
    searchAliases: ["audio", "music", "sound"],
    description: "An audio file in the document, as one audio clip",
    category: "INPUT",
    family: "video",
    capabilities: {
        sizing: { kind: "resizable" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
    },
    width: 200,
    height: 96,
    minWidth: 120,
    minHeight: 72,
    paramsVersion: 1,

    ports: {
        inputs: [],
        outputs: [
            { id: "out-video", name: "Audio", type: "video" },
        ],
    },

    // Fully custom body (AudioSourceNode.tsx).
    parameters: {},

    getDefaultParams(): AudioSourceParams {
        return { assetRef: "", sourceGuid: "", duration: 0, codec: "" }
    },

    async execute(
        params: AudioSourceParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        if (!params.assetRef || params.duration <= 0) {
            return [{ portId: "out-video", output: { type: "empty" } }]
        }
        // Once per session.
        const path = ensureAssetExtracted(context.readAsset, params.assetRef, audioExtension(params.codec))
        if (!path) return [{ portId: "out-video", output: { type: "empty" } }]

        // A tiny raster keeps session/texture math harmless; the native engine plays
        // audio with no videoComposition.
        const descriptor: VideoCompositionDesc = {
            schemaVersion: 2,
            width: 2, height: 2, fps: 0,
            duration: params.duration,
            tracks: [{
                clips: [{
                    sourceRef: { path, guid: params.sourceGuid, hasAudio: true },
                    timelineStart: 0,
                    duration: params.duration,
                    sourceIn: 0,
                    speed: 1,
                    kind: "audio",
                }],
            }],
        }
        return [{ portId: "out-video", output: { type: "video", descriptor } }]
    },
}
