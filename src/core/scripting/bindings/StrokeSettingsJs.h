#pragma once

// The JS BrushSettings object as the native stroke engine reads it (#770):
// one reader for every magerie.stroke binding, so the pieces never drift.
//
// The rules follow what the JS computes with the same object:
//   - an optional field (JS reads it with `?? x`) is absent when the property
//     is undefined OR null; otherwise its number (ToNumber, so NaN, -0 and the
//     infinities pass through untouched), bool (ToBoolean) or string;
//   - a raw field (size, spacing, and min / max / curve inside a present
//     dynamics mapping, x / y of a pressure-curve point) is ToNumber even when
//     undefined, so it is NaN where JS arithmetic would make it NaN;
//   - dynamics is present when the object exists, and each of its size /
//     opacity / flow mappings is its own optional;
//   - blendMode is "" when undefined or null.

#include "stroke/StrokeSettings.h"

#include "quickjs.h"

namespace magerie {

stroke::StrokeSettings ReadStrokeSettings(JSContext* ctx, ::JSValue obj);

} // namespace magerie
