#pragma once

// The app's cursors: which OS cursor a style shows, and that cursor as an
// image for a Record Mode export, which draws the cursor into its frames
// (record/ExportCursor.h). One style map, so the cursor on screen and the one
// in the video are the same. The window and the headless host both use it: a
// headless export (`magerie export-take`) shows the take's cursor too.

#import <AppKit/AppKit.h>

#include "record/ExportCursor.h"

#include <string>

// The 4-way "move" arrow, which macOS has no cursor for.
NSCursor* MagerieMoveCursor(void);

// The OS cursor for an app cursor style (an override or a hover style): nil
// for "none"; the arrow for "default", no style, or a style with no OS cursor.
NSCursor* MagerieCursorForStyle(const std::string& style);

// The export's cursor image for `style` at `scale` pixels a point, the drag
// cursors and "drag-count:<n>" included (App::SetCursorImages).
bool MagerieSystemCursorImage(const std::string& style, float scale, magerie::CursorImage* out);
