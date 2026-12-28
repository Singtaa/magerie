#pragma once

#include <string>

namespace magerie {

// The user-data folder of a WebView2 environment (the video players', the
// Webpage renderer's). A person's app keeps one per use under %TEMP%, so its
// cache and cookies last. A --test run gets its own,
// %TEMP%\Magerie-test-webview2\<pid>-<name>, so two runs from two checkouts
// never share a browser process or its files, and a test starts with no
// state a run before left; folders of runs whose process is gone are removed
// at the first call.
std::wstring WebView2DataDir(const wchar_t* name);

// A folder of this process alone, in the app as in a test:
// %TEMP%\Magerie-webview2-runs\<pid>-<name>, swept the same way. For an
// environment whose browser arguments differ from one process to the next (the
// Webpage renderer's proxy port): WebView2 refuses a view when a browser with
// other arguments already runs on the folder. Nothing in it lasts.
std::wstring WebView2RunDir(const wchar_t* name);

} // namespace magerie
