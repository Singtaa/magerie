// AppleForeignWindowWatch - under --test, the native windows the app shows
// without the dialog provider (an NSDocument sheet, a system panel, an
// app-modal window), for DialogProvider::TakeForeignWindowsForTests.
// Main thread only.
#pragma once

#include <vector>
#include "dialogs/DialogProvider.h"

@class NSWindow;

namespace magerie {

// Watches from now on, by AppKit's window notifications (no timer): each
// window that comes up, once. Called once, under --test.
void StartForeignWindowWatch();

// Records an attempted presentation which the windowless harness prevented.
void RecordSuppressedForeignWindow(NSWindow* window, const char* kind);

// The windows found since the last take, oldest first; empty when the watch
// never started.
std::vector<DialogProvider::ForeignWindow> TakeForeignWindows();

// Closes one as its Cancel (or Escape) would, if it is still up.
void DismissForeignWindow(long long id);

} // namespace magerie
