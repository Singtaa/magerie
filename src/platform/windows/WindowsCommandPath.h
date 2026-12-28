#pragma once

// The magerie command on the user's PATH (Windows half of
// core/os/CommandPath.h). An install adds this app's command folder,
// <app>\Resources\bin (magerie.cmd), to the user PATH (HKCU\Environment);
// an uninstall removes it. Velopack keeps <install>\current stable across
// updates, so the entry outlives them. No shell profile is touched.
//
// Callers: WinMain's Velopack hooks (after install, after update, before
// uninstall) for the direct build, and the Steam build's first launch, which
// adds it once (a marker under HKCU\Software\DragonGround\Magerie keeps a
// person's later removal standing). A development build never calls it.

#include <string>

namespace magerie::windows {

/** <this exe's folder>\Resources\bin. */
std::wstring CommandDirOfThisApp();

/** Add `dir` to the user PATH unless it, or another folder holding a
 *  magerie.cmd, is there already; then tell running programs the environment
 *  changed, and record the entry (HKCU\Software\DragonGround\Magerie,
 *  CommandPathEntry) as Magerie's. True when the PATH holds the command
 *  after the call. */
bool AddCommandDirToUserPath(const std::wstring& dir);

/** Remove the user PATH entry an install recorded adding, exactly as it was
 *  written (its last copy); an entry the person added, spelt the same or
 *  another way, and every other, stays as written. The PATH is read again
 *  just before the write (os/CommandPath.h). */
bool RemoveCommandDirFromUserPath(const std::wstring& dir);

/** The Steam build's first launch: AddCommandDirToUserPath once per user. */
void OfferCommandPathOnce();

} // namespace magerie::windows
