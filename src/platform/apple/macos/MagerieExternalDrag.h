#pragma once

// The window's drag destination, shared by MetalView and MagerieWindow: what
// a drag from another app (a Finder file) carries, as App::OnExternalDrag and
// App::OnFileDrop take it (input/ExternalDrag.h). While the drag runs AppKit
// sends no mouse events: the drag's enter, updates and exit are the only
// account of the pointer, and the OS draws the cursor, the operation's badge,
// the items' images and their count. Record Mode records them from here
// (docs/design/record-mode.md, "A drag from another app").

#import <AppKit/AppKit.h>

#include "input/ExternalDrag.h"
#include "record/ExportCursor.h"

#include <string>
#include <vector>

// The operation the window answers: Copy for file URLs, else None.
NSDragOperation MagerieDragOperation(id<NSDraggingInfo> info);

// The drag in `view`'s top-left points, as answered with `op`. Enter carries
// the items' images (the dragged items' own, else their files' icons).
magerie::ExternalDrag MagerieExternalDragFrom(id<NSDraggingInfo> info, NSView* view, magerie::ExternalDrag::Phase phase,
                                              NSDragOperation op);

// The dropped files and the drop point in `view`'s top-left points; false
// when the drag carries no file URL.
bool MagerieDroppedFiles(id<NSDraggingInfo> info, NSView* view, std::vector<std::string>* files, float* x, float* y);

// The count badge a drag of `count` items shows, at `scale` pixels a point,
// its hotspot at its middle (ExportCursor's "drag-count:<n>").
bool MagerieDragCountImage(int count, float scale, magerie::CursorImage* out);

// TEST ONLY: runs `destination`'s own NSDraggingDestination methods with a
// drag a Finder drag of `files` would be ("enter", "move", "exit" or "drop"
// at `x`, `y`, the view's top-left points). One drag at a time; false for an
// unknown phase or a move, exit or drop with no drag entered.
bool MagerieInjectExternalDrag(NSView<NSDraggingDestination>* destination, const std::string& phase, float x, float y,
                               const std::vector<std::string>& files);
