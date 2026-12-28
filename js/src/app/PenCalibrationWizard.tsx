// Pen-pressure calibration (docs/archive/reviews/pressure-calibration-design.md
// §4): Sample collects raw pressure, Test paints THROUGH the fitted candidate.
// In app/, not components/: it imports node-graph and brush-library.

import React, { useCallback, useMemo, useRef, useState } from "react"
import { View, Text, BodyText, Button, Pressable, useOverlayFocus } from "../components"
import { useModalKeys } from "../keybindings"
import { BrushCurveEditor } from "../node-graph"
import {
    fitPressureCalibration,
    nudgePressureCalibration,
    evalCurve,
    MIN_CALIBRATION_SAMPLES,
} from "../brush"
import type { CurvePoint } from "../brush"
import { useColors, useOverlay, useFullScreenTypography, useSpacing } from "../theme"
import { PressureScratchCanvas } from "./PressureScratchCanvas"

/** The fewest lifts that can show a light / medium / hard spread. */
const MIN_CALIBRATION_STROKES = 3

const NUDGE_STEP = 0.08

// The card stays within the Settings modal's 760x560 with the Advanced plot
// open: there is no window-size API to size against.
const SCRATCH_W = 560
const SCRATCH_H = 180

/** 110, not 120: DirectWrite text runs taller, and 120 put the card 2px over
 *  the 560 budget on Windows. */
const CURVE_PLOT_H = 110

export interface PenCalibrationWizardProps {
    /** Not called on cancel. */
    onSave: (curve: CurvePoint[]) => void
    onClose: () => void
}

export function PenCalibrationWizard({ onSave, onClose }: PenCalibrationWizardProps) {
    const colors = useColors()
    const overlay = useOverlay()
    const typo = useFullScreenTypography()
    const sp = useSpacing()

    const [stage, setStage] = useState<"sample" | "test">("sample")
    const [sampleCount, setSampleCount] = useState(0)
    const [strokeCount, setStrokeCount] = useState(0)
    const [candidate, setCandidate] = useState<CurvePoint[] | null>(null)
    const [fitError, setFitError] = useState<string | null>(null)
    const [showAdvanced, setShowAdvanced] = useState(false)
    const [clearToken, setClearToken] = useState(0)
    const [sawNonPen, setSawNonPen] = useState(false)

    const samplesRef = useRef<number[]>([])
    // For "Reset to natural".
    const fittedRef = useRef<CurvePoint[] | null>(null)

    useOverlayFocus("pen-calibration-wizard")
    useModalKeys()

    // Pen only: a mouse is a flat 1.0 and trackpad force is another domain.
    // Non-pen input still PAINTS.
    const handleSample = useCallback((raw: number, pointerType: string) => {
        if (pointerType !== "pen") {
            setSawNonPen(true)
            return
        }
        samplesRef.current.push(raw)
        setSampleCount(samplesRef.current.length)
    }, [])

    // Only strokes with pen samples count toward the gate.
    const samplesAtLastStrokeRef = useRef(0)
    const handleStrokeEnd = useCallback(() => {
        if (samplesRef.current.length <= samplesAtLastStrokeRef.current) return
        samplesAtLastStrokeRef.current = samplesRef.current.length
        setStrokeCount(c => c + 1)
    }, [])

    const wipeSamples = useCallback(() => {
        samplesRef.current = []
        samplesAtLastStrokeRef.current = 0
        setSampleCount(0)
        setStrokeCount(0)
        setFitError(null)
        setSawNonPen(false)
        setClearToken(t => t + 1)
    }, [])

    const canFit = sampleCount >= MIN_CALIBRATION_SAMPLES && strokeCount >= MIN_CALIBRATION_STROKES

    const handleNext = useCallback(() => {
        const fitted = fitPressureCalibration(samplesRef.current)
        if (!fitted) {
            setFitError("Your pressure range is already close to the default response. Draw again with more contrast between light and hard, or keep the default.")
            return
        }
        fittedRef.current = fitted
        setCandidate(fitted)
        setFitError(null)
        setStage("test")
        setClearToken(t => t + 1)
    }, [])

    const handleBack = useCallback(() => {
        setStage("sample")
        setCandidate(null)
        fittedRef.current = null
        wipeSamples()
    }, [wipeSamples])

    const handleNudge = useCallback((delta: number) => {
        setCandidate(c => nudgePressureCalibration(c, delta))
    }, [])

    const handleResetToNatural = useCallback(() => {
        if (fittedRef.current) setCandidate(fittedRef.current.map(p => ({ ...p })))
    }, [])

    const handleDone = useCallback(() => {
        if (candidate) onSave(candidate)
        onClose()
    }, [candidate, onSave, onClose])

    // The global LUT installs only from saved settings.
    const transform = useMemo(() => {
        if (stage !== "test" || !candidate) return undefined
        return (raw: number) => evalCurve(candidate, raw)
    }, [stage, candidate])

    const handleKeyDown = useCallback((e: { key: string; preventDefault: () => void; stopPropagation: () => void }) => {
        if (e.key === "Escape") {
            e.preventDefault()
            e.stopPropagation()
            onClose()
        }
    }, [onClose])

    const hint = stage !== "sample"
        ? "Draw as you normally would. Adjust if it feels off."
        : (sawNonPen && sampleCount === 0
            ? "No pen detected. Pressure calibration needs a pen or tablet."
            : strokeCount < MIN_CALIBRATION_STROKES
                ? `${strokeCount} of ${MIN_CALIBRATION_STROKES} strokes`
                : sampleCount < MIN_CALIBRATION_SAMPLES
                    ? "Keep going, a little more"
                    : `${strokeCount} strokes recorded`)

    return (
        <View
            testID="pen-calibration-backdrop"
            style={{
                position: "absolute",
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
                backgroundColor: overlay.backdropColor,
                justifyContent: "center",
                alignItems: "center",
            }}
            onPointerDown={(e) => e.stopPropagation()}
        >
            <View
                testID="pen-calibration-wizard"
                style={{
                    backgroundColor: colors.surface,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: colors.border,
                    padding: 32,
                    gap: sp.md,
                    alignItems: "stretch",
                }}
                onKeyDown={handleKeyDown}
                focusable={true}
            >
                <Text
                    testID="pen-calibration-title"
                    style={{ color: colors.text, fontSize: typo.fontSizeXl, fontWeight: typo.fontWeightBold }}
                >
                    {stage === "sample" ? "Calibrate Pen Pressure" : "Test the Response"}
                </Text>
                <BodyText
                    testID="pen-calibration-instruction"
                    style={{ color: colors.textPrimary, fontSize: typo.fontSizeBase, width: SCRATCH_W }}
                >
                    {stage === "sample"
                        ? "Draw a few strokes. Light to hard, whatever feels natural."
                        : "Same surface, now using your calibrated response."}
                </BodyText>

                <PressureScratchCanvas
                    width={SCRATCH_W}
                    height={SCRATCH_H}
                    onSample={handleSample}
                    onStrokeEnd={handleStrokeEnd}
                    transform={transform}
                    clearToken={clearToken}
                />

                <Text
                    testID="pen-calibration-hint"
                    style={{ color: colors.textPrimary, fontSize: typo.fontSizeSm }}
                >
                    {hint}
                </Text>

                {fitError && (
                    <BodyText
                        testID="pen-calibration-fit-error"
                        style={{ color: colors.textPrimary, fontSize: typo.fontSizeSm, width: SCRATCH_W }}
                    >
                        {fitError}
                    </BodyText>
                )}

                {stage === "test" && (
                    <View style={{ flexDirection: "row", gap: sp.sm, alignItems: "center" }}>
                        <Button
                            testID="pen-calibration-lighter"
                            label="Lighter"
                            variant="outline"
                            onPress={() => handleNudge(NUDGE_STEP)}
                        />
                        <Button
                            testID="pen-calibration-firmer"
                            label="Firmer"
                            variant="outline"
                            onPress={() => handleNudge(-NUDGE_STEP)}
                        />
                        <Button
                            testID="pen-calibration-reset-natural"
                            label="Reset to natural"
                            variant="ghost"
                            onPress={handleResetToNatural}
                        />
                        <View style={{ flex: 1 }} />
                        <Pressable
                            testID="pen-calibration-advanced-toggle"
                            onPress={() => setShowAdvanced(s => !s)}
                        >
                            <Text style={{ color: colors.textPrimary, fontSize: typo.fontSizeSm }}>
                                {showAdvanced ? "Hide advanced" : "Advanced"}
                            </Text>
                        </Pressable>
                    </View>
                )}

                {stage === "test" && showAdvanced && (
                    <View testID="pen-calibration-advanced" style={{ width: SCRATCH_W }}>
                        <BrushCurveEditor
                            testID="pen-calibration-curve"
                            label="Pressure response"
                            value={candidate ?? undefined}
                            onChange={(points) => setCandidate(points)}
                            height={CURVE_PLOT_H}
                        />
                    </View>
                )}

                <View style={{ flexDirection: "row", gap: sp.sm, alignItems: "center", marginTop: sp.xs }}>
                    {stage === "sample" ? (
                        <Button
                            testID="pen-calibration-redraw"
                            label="Redraw"
                            variant="ghost"
                            disabled={sampleCount === 0}
                            onPress={wipeSamples}
                        />
                    ) : (
                        <Button
                            testID="pen-calibration-back"
                            label="Back"
                            variant="ghost"
                            onPress={handleBack}
                        />
                    )}
                    <View style={{ flex: 1 }} />
                    <Button
                        testID="pen-calibration-cancel"
                        label="Cancel"
                        variant="outline"
                        onPress={onClose}
                    />
                    {stage === "sample" ? (
                        <Button
                            testID="pen-calibration-next"
                            label="Next"
                            intent="primary"
                            disabled={!canFit}
                            onPress={handleNext}
                        />
                    ) : (
                        <Button
                            testID="pen-calibration-done"
                            label="Done"
                            intent="primary"
                            disabled={!candidate}
                            onPress={handleDone}
                        />
                    )}
                </View>
            </View>
        </View>
    )
}
