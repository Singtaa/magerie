// Utility exports

export type { ChangePhase, RGB, RGBA, HSL, HSV, OKLCH, OKLAB, WordStop, LinePos, KeymapPlatform, KeyChord, CaretMove, CaretDelete, CaretCommand, FuzzyMatch, ReadRetry, RetryTimers, LocalPointerElement, LocalPointerEvent, PressTime, CursorClaim, CursorClaimTier, FieldMath } from "./types"

export { PathBuilder, createBezierEdge, createDirectedBezierEdge } from "./PathBuilder"

export { hsvToRgb, rgbToHsv, hueToRgb, rgbToHsl, hslToRgb, parseHex, hexToRgba, hexToRgb, hexAlpha, rgbToHex } from "./color"
export { srgbToOklch, oklchToSrgb, srgbToOklab, oklabToSrgb, clampRgb, srgbToLinear, linearToSrgb } from "./color"

export { mulberry32 } from "./random"

export { wordLeft, wordRight, wordRangeAt, wordStartBefore, wordLeftInLines, wordRightInLines, wordRangeInLines } from "./wordNav"

export { keymapPlatform, windowsCaretModifier } from "./caretKeys"

export { fuzzyMatch } from "./fuzzyMatch"


export { createReadRetry, READ_RETRY_WAITS_MS } from "./readRetry"

export { isWindowsPlatform, isMacOSPlatform, commandKeyHeld } from "./platform"

export { localPointer } from "./pointer"

export { pressTime, isDoublePress } from "./pressTime"

export { createCursorClaim, useCursorClaim, claimedCursor } from "./cursorClaims"

export { registerSuiteGlobal } from "./suiteGlobals"

export { isWindowFocused, onWindowFocusChange } from "./windowFocus"

export { parseFieldMath, resolveTypedNumber, shownNumber } from "./fieldMath"
export type { SuiteGlobal } from "./types"
