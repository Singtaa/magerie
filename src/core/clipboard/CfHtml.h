// Windows "HTML Format" (CF_HTML): the header of byte offsets in front of the
// markup that Windows apps read and write HTML through. Pure functions, so
// both platforms' suites pin them; only the Windows clipboard calls them.
#pragma once

#include <string>

namespace magerie {
namespace clipboard {

// A parsed payload. Header offsets are UTF-8 byte offsets.
struct CfHtml {
    std::string html;       // the fragment, else the HTML section, else what follows the header
    std::string document;   // the HTML section (StartHTML..EndHTML), else `html`
    std::string sourceUrl;
};
CfHtml ParseCfHtml(const std::string& payload);

// The payload for `html`: Version 0.9 and the four offsets, the markup
// wrapped in <html><body> with its fragment comments when it has no <html>
// of its own (the Spreadsheet's copy is a bare <table>). "" for "".
std::string BuildCfHtml(const std::string& html);

}  // namespace clipboard
}  // namespace magerie
