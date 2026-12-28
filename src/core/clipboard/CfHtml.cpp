#include "clipboard/CfHtml.h"

#include <cctype>
#include <cstdio>

namespace magerie {
namespace clipboard {

namespace {

// -1 when absent or not a decimal (CF_HTML writes -1 for an absent StartHTML).
long long HeaderOffset(const std::string& value) {
    if (value.empty()) return -1;
    long long v = 0;
    for (char c : value) {
        if (c < '0' || c > '9') return -1;
        v = v * 10 + (c - '0');
        if (v > (1LL << 40)) return -1;
    }
    return v;
}

std::string Trim(const std::string& s) {
    size_t a = 0, b = s.size();
    while (a < b && std::isspace(static_cast<unsigned char>(s[a]))) a++;
    while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) b--;
    return s.substr(a, b - a);
}

std::string Slice(const std::string& s, long long start, long long end) {
    if (start < 0 || end < start || end > static_cast<long long>(s.size())) return {};
    return s.substr(static_cast<size_t>(start), static_cast<size_t>(end - start));
}

bool HasHtmlElement(const std::string& html) {
    for (size_t i = 0; i + 5 <= html.size(); i++) {
        if (html[i] != '<') continue;
        std::string tag;
        for (size_t k = 1; k <= 4; k++) tag += static_cast<char>(std::tolower(static_cast<unsigned char>(html[i + k])));
        const char after = i + 5 < html.size() ? html[i + 5] : '>';
        if (tag == "html" && (after == '>' || std::isspace(static_cast<unsigned char>(after)))) return true;
    }
    return false;
}

}  // namespace

CfHtml ParseCfHtml(const std::string& payload) {
    CfHtml out;
    long long startHtml = -1, endHtml = -1, startFragment = -1, endFragment = -1;
    // "Name:value" lines until the markup or StartHTML.
    size_t pos = 0;
    while (pos < payload.size()) {
        if (startHtml >= 0 && static_cast<long long>(pos) >= startHtml) break;
        const size_t eol = payload.find_first_of("\r\n", pos);
        const std::string line = payload.substr(pos, eol == std::string::npos ? std::string::npos : eol - pos);
        const size_t colon = line.find(':');
        if (line.empty() || line[0] == '<' || colon == std::string::npos) break;
        const std::string name = line.substr(0, colon);
        const std::string value = Trim(line.substr(colon + 1));
        if (name == "StartHTML") startHtml = HeaderOffset(value);
        else if (name == "EndHTML") endHtml = HeaderOffset(value);
        else if (name == "StartFragment") startFragment = HeaderOffset(value);
        else if (name == "EndFragment") endFragment = HeaderOffset(value);
        else if (name == "SourceURL") out.sourceUrl = value;
        if (eol == std::string::npos) { pos = payload.size(); break; }
        pos = payload.find_first_not_of("\r\n", eol);
        if (pos == std::string::npos) pos = payload.size();
    }
    const std::string section = Slice(payload, startHtml, endHtml);
    const std::string rest = pos < payload.size() ? payload.substr(pos) : std::string();
    out.html = Slice(payload, startFragment, endFragment);
    if (out.html.empty()) out.html = section;
    if (out.html.empty()) out.html = rest;
    // Excel opens its fragment inside the <table>, so a reader after the
    // table wants the whole section.
    out.document = !section.empty() ? section : !rest.empty() ? rest : out.html;
    return out;
}

std::string BuildCfHtml(const std::string& html) {
    if (html.empty()) return {};
    const bool wrap = !HasHtmlElement(html);
    const std::string pre = wrap ? "<html>\r\n<body>\r\n<!--StartFragment-->" : "";
    const std::string post = wrap ? "<!--EndFragment-->\r\n</body>\r\n</html>" : "";
    // Every offset is written as ten digits, so the header's length is known
    // before the offsets are.
    auto header = [](size_t sh, size_t eh, size_t sf, size_t ef) {
        char buf[160];
        std::snprintf(buf, sizeof buf,
                      "Version:0.9\r\nStartHTML:%010zu\r\nEndHTML:%010zu\r\nStartFragment:%010zu\r\nEndFragment:%010zu\r\n",
                      sh, eh, sf, ef);
        return std::string(buf);
    };
    const size_t startHtml = header(0, 0, 0, 0).size();
    const size_t startFragment = startHtml + pre.size();
    const size_t endFragment = startFragment + html.size();
    const size_t endHtml = endFragment + post.size();
    return header(startHtml, endHtml, startFragment, endFragment) + pre + html + post;
}

}  // namespace clipboard
}  // namespace magerie
