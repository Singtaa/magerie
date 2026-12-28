#pragma once

#include <string>

namespace magerie {

// Recursively remove the macOS `com.apple.quarantine` xattr from `path` (a file
// or a directory bundle such as a CoreML `.mlpackage`). Apple's CoreML refuses
// to load quarantined models (enforced since 2026-02-18), so downloaded model
// addons must be de-quarantined after install (#343).
//
// A missing xattr counts as success. No-op returning true on non-Apple
// platforms (Windows has no equivalent for model files loaded, not executed).
// Returns false only on a real removal error.
bool ClearQuarantine(const std::string& path);

} // namespace magerie
