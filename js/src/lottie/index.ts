// lottie - Lottie / dotLottie import into a Frame's members + Keyframes tracks
// (K-P2, #633). Entry point: re-exports only.

export { importLottie, parseLottieSource, isLottieJson, describeLottieImportLoss, scaleKeyTracks } from "./lottieImport"
export { listZipEntries, readZipText, inflate, utf8 } from "./zip"
export type {
    LottieImportOptions,
    LottieImportResult,
    LottieImportStats,
    LottieAnimation,
    LottieLayer,
    LottieShape,
    LottieProperty,
    LottieKeyframe,
    LottieTransform,
    LottieBezier,
    LottieAsset,
    LottieDash,
    ZipEntry,
    LottieExportGroup,
    LottieExportInput,
    LottieExportMember,
    LottieExportResult,
    LottieExportStats,
} from "./types"
export { exportLottie, sampleAnimationToTracks, describeLottieExportLoss } from "./lottieExport"
