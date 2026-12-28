// ClipboardTestMode - process-local clipboard text under `--test` (#590).
//
// The system pasteboard is MACHINE-global, not process-global. `./test.sh
// --parallel N` runs N binaries at once and clipboard-touching suites are
// spread across every shard (measured 6/3/4/2 at N=4), so two shards could
// clobber each other between a copy and its paste. That is the flake #590
// reported, and scheduling around it (shard affinity) would have been a rule
// nothing enforces.
//
// This removes the failure class instead: in test mode the text clipboard is
// an in-process buffer, so no shard can reach NSPasteboard / the Win32
// clipboard at all. It sits BELOW both entry points on purpose - the JS
// bindings (magerie.copyToClipboard) and the native editor paths
// (TextInputElement's Cmd+C/V) both route through magerie::Clipboard, and
// gating only the JS side would leave a test writing to one buffer while the
// element read another.
//
// Covers the WHOLE clipboard, not just text. A half-local clipboard is
// incoherent: a real SetText clears the pasteboard, so a test that copies text
// and then asserts "no image present" would otherwise be reading whatever the
// developer happened to have copied in another app.
#pragma once

#include "clipboard/Clipboard.h"

#include <string>
#include <vector>

namespace magerie {
namespace clipboard_testmode {

/** True when the process was launched with --test (g_testConfig.testMode),
 *  unless MAGERIE_TEST_SYSTEM_CLIPBOARD=1 keeps the system clipboard for the
 *  run: one filtered run by hand that reads the real clipboard
 *  (laser-capture-system-clipboard.test.tsx). It overwrites the machine's
 *  clipboard, so no plain run sets it. The entry points install the
 *  process-local clipboard exactly when this is true. */
bool Enabled();

void SetText(const std::string& text);
std::string GetText();

/** Monotonic per-process stand-in for NSPasteboard.changeCount. Advances on
 *  every write, because callers use it to detect "someone replaced the
 *  clipboard" (pixel-clipboard entries invalidate off it). */
int GetChangeCount();

// Image side. Writing either kind clears the other, mirroring the platform
// clearContents semantics that the text/image tests rely on.
bool HasImage();
/** Absolute path of the image last written, or "" when none. */
std::string ImagePath();
void SetImagePath(const std::string& path);
/** An image set from PNG bytes (SetImagePNG), "" when the image is a path. */
std::string ImagePNG();
void SetImagePNG(const std::string& png);

// What another app copies (smart paste, #1090): text plus flavours plus file
// paths, written together, as one copy replaces the whole pasteboard. Clears
// the image. Text and image writes clear these in turn.
void SetContents(const std::string& text, const ClipboardFlavors& flavors,
                 const std::vector<std::string>& filePaths);
ClipboardFlavors Flavors();
std::vector<std::string> FilePaths();

}  // namespace clipboard_testmode
}  // namespace magerie
