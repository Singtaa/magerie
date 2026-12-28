#pragma once

// The BrushSettings fields the stroke engine reads (#770), as the binding
// hands them over from JS. A field JS reads with `?? x` stays a
// std::optional here, so the default is applied where JS applies it, and an
// absent field never turns into a sentinel number. A field JS reads raw is a
// plain double: an undefined one is NaN, as JS arithmetic makes it (a
// DynamicsMapping missing its curve is NaN, not 1).

#include <limits>
#include <optional>
#include <string>
#include <vector>

namespace magerie::stroke {

// DynamicsMapping: a 0..1 input through min / max / curve. Read raw, so an
// unset field is NaN (the bits QuickJS reads `undefined` as), never 1.
struct DynamicsMapping {
    double min = std::numeric_limits<double>::quiet_NaN();
    double max = std::numeric_limits<double>::quiet_NaN();
    double curve = std::numeric_limits<double>::quiet_NaN();
};

// BrushDynamics: the per-attribute pressure mappings (each optional).
struct BrushDynamics {
    std::optional<DynamicsMapping> size;
    std::optional<DynamicsMapping> opacity;
    std::optional<DynamicsMapping> flow;
};

// CurvePoint (the PEN panel's pressure graph).
struct CurvePoint {
    double x = 0;
    double y = 0;
};

struct StrokeSettings {
    double size = 0;
    double spacing = 0;
    std::string blendMode;  // "" when undefined
    std::optional<double> flow;  // QuickShape's replay only (`settings.flow ?? 1`)

    std::optional<double> taperStartLength, taperEndLength, taperSize, taperOpacity, taperPressure, taperTip;

    std::optional<std::vector<CurvePoint>> pressureCurve;
    std::optional<double> tiltAngle, tiltSize, tiltOpacity, tiltRoundness;
    std::optional<BrushDynamics> dynamics;

    std::optional<double> smoothing;
    std::optional<double> pressureSmoothing;
    std::optional<double> fallOff;
    // Flow's rise with the brush's diameter (flowSizeFactor).
    std::optional<double> flowSizeFrom, flowSizeTo, flowSizeGain;
    std::optional<double> count;
    std::optional<double> countJitter;

    std::optional<std::string> rotationMode;
    // The Pixel brush's tip ("round" | "square"): set, the canvas joins the
    // dabs in stroke order, so none re-fires (no catch-up, no mouse taper).
    std::optional<std::string> pixelShape;
    std::optional<bool>   rotationFollowStroke;
    std::optional<double> rotationScatter;
    std::optional<double> rotation;
    std::optional<double> rotationRandomized;
    std::optional<bool>   rotationFollowTilt;

    std::optional<double> jitterLateral, jitterLinear, spacingJitter;

    // "multiply" | "height"; height makes a mouse cut at MOUSE_GRAIN_PRESSURE.
    std::optional<std::string> grainApply;

    // Wet mix
    std::optional<double> pull, wetMixBlur, wetMixBlurJitter, dilution, charge, wetnessJitter;
};

}  // namespace magerie::stroke
