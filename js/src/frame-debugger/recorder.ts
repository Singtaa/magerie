// Frame recording - captures frames during interactions

import type { Recording, CaptureOptions } from "./types"
import { captureFrame } from "./capture"

let recording: Recording | null = null
let recordingOptions: CaptureOptions | undefined

export function startRecording(opts?: CaptureOptions): void {
    recording = {
        frames: [],
        startTime: Date.now(),
        endTime: 0,
        duration: 0,
    }
    recordingOptions = opts
    // Capture initial frame
    recording.frames.push(captureFrame(recordingOptions))
}

export function captureRecordingFrame(): void {
    if (!recording) return
    recording.frames.push(captureFrame(recordingOptions))
}

export function stopRecording(): Recording {
    if (!recording) {
        throw new Error("No recording in progress")
    }
    // Capture final frame
    recording.frames.push(captureFrame(recordingOptions))
    recording.endTime = Date.now()
    recording.duration = recording.endTime - recording.startTime
    const result = recording
    recording = null
    recordingOptions = undefined
    return result
}
