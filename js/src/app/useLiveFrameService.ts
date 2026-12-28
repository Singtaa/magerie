// One provider per process (the engine has one slot); refs keep the latest
// pipeline and graph without re-registering.

import { useEffect, useRef } from "react"
import type { MutableRefObject } from "react"
import { getChildGraphId, getChildGraphPortSlots } from "../node-graph"
import { transitionGraphInterface } from "../video"
import type { NativePipelineEngine } from "../pipeline"
import { serveLiveFrame, serveTransitionFrame } from "./liveFrameProvider"

export function useLiveFrameService(options: {
    pipelineEngine: NativePipelineEngine | null
}): void {
    const pipeRef = useRef(options.pipelineEngine)
    pipeRef.current = options.pipelineEngine
    useEffect(() => {
        if (!magerie.video?.setLiveFrameProvider) return
        magerie.video.setLiveFrameProvider((requestId, ref, srcId, clipTime, w, h) => {
            serveLiveFrame({
                runner: () => pipeRef.current,
                releaseTexture: (id) => magerie.gpu?.releaseTexture(id),
                complete: (id, out) => magerie.video.completeLiveFrame(id, out),
            }, requestId, ref, srcId, clipTime, w, h)
        })
        // Older engines lack it.
        magerie.video.setLiveTransitionProvider?.((requestId, ref, srcA, srcB, progress, durationSec, w, h) => {
            serveTransitionFrame({
                runner: () => pipeRef.current,
                resolveChildGraphId: getChildGraphId,
                resolveTransitionInterface: (graphNodeId) => {
                    const slots = getChildGraphPortSlots(graphNodeId)
                    return slots ? transitionGraphInterface(slots) : null
                },
                releaseTexture: (id) => magerie.gpu?.releaseTexture(id),
                complete: (id, out) => magerie.video.completeLiveFrame(id, out),
            }, requestId, ref, srcA, srcB, progress, durationSec, w, h)
        })
    }, [])
}
