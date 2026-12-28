#pragma once

// The copy kept of a .mage file the first save in the current layout
// rewrites (#1516): an older Magerie can't open what that save leaves, so
// the file it could open stays beside it. core/storage's own unit.

#include <string>

namespace magerie {

// "Board.mage" to "Board (old copy).mage", or "(old copy 2)" and on: the
// first name with nothing there. A name too long for the ending is cut. ""
// when none of the first thousand is free.
std::string OldCopyPath(const std::string& path);

// A whole copy of `path` at OldCopyPath, never over another file. The copy's
// path, or "" with nothing left behind.
std::string KeepOldCopy(const std::string& path);

} // namespace magerie
