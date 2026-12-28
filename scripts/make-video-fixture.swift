// make-video-fixture.swift
// Generates the tiny H.264 test fixture used by js/tests/video-nodes.test.tsx:
//   js/tests/fixtures/video/tiny.mp4  (64x36, 16 frames @ 8fps = 2.0s, silent)
// Frames sweep hue so individual frames are distinguishable if a test ever
// needs to pin frame content. Run from the repo root:
//   swift scripts/make-video-fixture.swift
// The output is checked in; re-run only if the fixture needs to change.

import AVFoundation
import CoreVideo
import Foundation

let width = 64
let height = 36
let fps: Int32 = 8
let frameCount = 16

let outDir = "js/tests/fixtures/video"
let outPath = "\(outDir)/tiny.mp4"
try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)
try? FileManager.default.removeItem(atPath: outPath)

let url = URL(fileURLWithPath: outPath)
let writer = try! AVAssetWriter(outputURL: url, fileType: .mp4)

let settings: [String: Any] = [
    AVVideoCodecKey: AVVideoCodecType.h264,
    AVVideoWidthKey: width,
    AVVideoHeightKey: height,
]
let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
input.expectsMediaDataInRealTime = false
let adaptor = AVAssetWriterInputPixelBufferAdaptor(
    assetWriterInput: input,
    sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: width,
        kCVPixelBufferHeightKey as String: height,
    ])
writer.add(input)
writer.startWriting()
writer.startSession(atSourceTime: .zero)

func makeFrame(_ index: Int) -> CVPixelBuffer {
    var pb: CVPixelBuffer?
    CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, nil, &pb)
    let buf = pb!
    CVPixelBufferLockBaseAddress(buf, [])
    let base = CVPixelBufferGetBaseAddress(buf)!
    let stride = CVPixelBufferGetBytesPerRow(buf)
    // Simple hue sweep: frame N is a solid color, with a white top-left
    // quadrant marker growing over time for visual scrubbing checks.
    let t = Double(index) / Double(frameCount)
    let r = UInt8(255 * abs(sin(t * .pi)))
    let g = UInt8(255 * t)
    let b = UInt8(255 * (1 - t))
    for y in 0..<height {
        let row = base.advanced(by: y * stride).assumingMemoryBound(to: UInt8.self)
        for x in 0..<width {
            let marker = x < (index * width / frameCount) && y < height / 4
            row[x * 4 + 0] = marker ? 255 : b
            row[x * 4 + 1] = marker ? 255 : g
            row[x * 4 + 2] = marker ? 255 : r
            row[x * 4 + 3] = 255
        }
    }
    CVPixelBufferUnlockBaseAddress(buf, [])
    return buf
}

for i in 0..<frameCount {
    while !input.isReadyForMoreMediaData { usleep(1000) }
    let time = CMTime(value: CMTimeValue(i), timescale: fps)
    adaptor.append(makeFrame(i), withPresentationTime: time)
}
input.markAsFinished()
let sema = DispatchSemaphore(value: 0)
writer.finishWriting { sema.signal() }
sema.wait()
print("wrote \(outPath): \(writer.status == .completed ? "ok" : "FAILED \(String(describing: writer.error))")")

// ── Audio fixtures (#415 audio A1) ───────────────────────────────────────
// tiny-tone.m4a : audio-only 2s 440Hz AAC. tiny-audio.mp4 : the tiny.mp4 video
// PLUS the same tone (a video-with-audio source). tiny.mp4 stays byte-identical
// (only these two outputs are added).

let toneDuration = 2.0
let toneSampleRate = 44100.0
let toneHz = 440.0
let tonePath = "\(outDir)/tiny-tone.m4a"
let audioVideoPath = "\(outDir)/tiny-audio.mp4"

// 1) Sine tone -> a temp CAF -> exported to AAC .m4a.
func writeTone() {
    let format = AVAudioFormat(standardFormatWithSampleRate: toneSampleRate, channels: 1)!
    let frames = AVAudioFrameCount(toneSampleRate * toneDuration)
    let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames)!
    pcm.frameLength = frames
    let ch = pcm.floatChannelData![0]
    for i in 0..<Int(frames) {
        ch[i] = Float(sin(2.0 * .pi * toneHz * Double(i) / toneSampleRate)) * 0.5
    }
    let cafURL = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("magerie-tone.caf")
    try? FileManager.default.removeItem(at: cafURL)
    let cafFile = try! AVAudioFile(forWriting: cafURL, settings: format.settings)
    try! cafFile.write(from: pcm)

    try? FileManager.default.removeItem(atPath: tonePath)
    let export = AVAssetExportSession(asset: AVURLAsset(url: cafURL), presetName: AVAssetExportPresetAppleM4A)!
    export.outputURL = URL(fileURLWithPath: tonePath)
    export.outputFileType = .m4a
    let s = DispatchSemaphore(value: 0)
    export.exportAsynchronously { s.signal() }
    s.wait()
    print("wrote \(tonePath): \(export.status == .completed ? "ok" : "FAILED \(String(describing: export.error))")")
}

// 2) Composition of the just-written tiny.mp4 video + the tone audio -> mp4.
func writeVideoWithAudio() {
    let comp = AVMutableComposition()
    let vAsset = AVURLAsset(url: URL(fileURLWithPath: outPath))
    let aAsset = AVURLAsset(url: URL(fileURLWithPath: tonePath))
    guard let vSrc = vAsset.tracks(withMediaType: .video).first,
          let aSrc = aAsset.tracks(withMediaType: .audio).first,
          let vTrack = comp.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid),
          let aTrack = comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else {
        print("tiny-audio.mp4 FAILED: missing tracks"); return
    }
    let vRange = CMTimeRange(start: .zero, duration: vAsset.duration)
    try! vTrack.insertTimeRange(vRange, of: vSrc, at: .zero)
    let aDur = CMTimeMinimum(vAsset.duration, aAsset.duration)
    try! aTrack.insertTimeRange(CMTimeRange(start: .zero, duration: aDur), of: aSrc, at: .zero)

    try? FileManager.default.removeItem(atPath: audioVideoPath)
    let export = AVAssetExportSession(asset: comp, presetName: AVAssetExportPresetPassthrough)!
    export.outputURL = URL(fileURLWithPath: audioVideoPath)
    export.outputFileType = .mp4
    let s = DispatchSemaphore(value: 0)
    export.exportAsynchronously { s.signal() }
    s.wait()
    print("wrote \(audioVideoPath): \(export.status == .completed ? "ok" : "FAILED \(String(describing: export.error))")")
}

writeTone()
writeVideoWithAudio()
