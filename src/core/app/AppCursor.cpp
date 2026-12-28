// App's cursor: the override, the custom image (the brush ring). Hover
// resolution stays in App.cpp (ResolveCursorFromHover).
#include "app/App.h"

namespace magerie {

void App::SetCursorOverride(const std::string& style) {
    _cursorOverride = style;
    // The override bypasses hover resolution, so _currentCursorStyle (what
    // ResolveCursorFromHover last applied) is stale: clear it, so the next resolve
    // after the override clears re-fires the callback even when its style matches
    // the old cache (a lasso's crosshair would leave the override-clear's arrow
    // up). Cleared BEFORE the callback: the Windows callback re-resolves from this
    // state, not its argument (#911).
    _currentCursorStyle.clear();
    if (_takeRecorder) _takeRecorder->OnCursorStyle(style, true);
    // When override is set, apply it directly (temporarily overrides custom cursor).
    // When cleared (empty), pass "" - the platform callback checks _hasCustomCursor
    // and restores the cached custom cursor if one is active.
    if (auto cb = _cursorChangeCallback) cb(style.empty() ? "" : style);
}

void App::SetCustomCursorCallback(CustomCursorCallback callback) {
    _customCursorCallback = std::move(callback);
}

void App::SetCustomCursor(const uint8_t* rgba, int width, int height, int hotspotX, int hotspotY, float pixelScale) {
    _hasCustomCursor = true;
    _customCursorScale = pixelScale > 0 ? pixelScale : 1;
    // An export draws the bitmap the OS shows (record/ExportCursor.h).
    if (_takeExport) _takeExport->Cursor().SetCustom(rgba, width, height, hotspotX, hotspotY, _customCursorScale);
    if (_takeRecorder) _takeRecorder->OnCustomCursor(rgba, width, height, hotspotX, hotspotY);
    if (auto cb = _customCursorCallback) cb(rgba, width, height, hotspotX, hotspotY);
}

void App::ClearCustomCursor() {
    _hasCustomCursor = false;
    if (_takeExport) _takeExport->Cursor().SetCustom(nullptr, 0, 0, 0, 0, 1);
    if (_takeRecorder) _takeRecorder->OnCustomCursor(nullptr, 0, 0, 0, 0);
    if (auto cb = _customCursorCallback) cb(nullptr, 0, 0, 0, 0);
    // Restore the current cursor style.
    if (auto cb = _cursorChangeCallback) {
        cb(_cursorOverride.empty() ? _currentCursorStyle : _cursorOverride);
    }
}

} // namespace magerie
