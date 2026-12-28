#pragma once

#include <string>
#include <string_view>

// UTF-8 <-> UTF-16 for the Windows W calls (#926 A11). Windows only: the body
// is os/windows/WinString.cpp, with no posix twin. Invalid input converts to
// U+FFFD, never an error. A NUL inside the view converts like any other unit;
// pass c_str() to stop at the first one.

namespace magerie::os {

std::wstring Utf8ToWide(std::string_view utf8);

std::string WideToUtf8(std::wstring_view wide);

} // namespace magerie::os
