#include "icon/IconRegistry.h"
#include "path/PathParser.h"
#include <sstream>
#include <algorithm>
#include <cctype>
#define _USE_MATH_DEFINES
#include <cmath>
#include <cstdio>
#include <stdexcept>

// MSVC's <cmath> does not expose M_PI even with _USE_MATH_DEFINES in some
// configurations (e.g. when the include order pulls <math.h> earlier).
#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

namespace magerie {

IconRegistry& IconRegistry::Instance() {
    static IconRegistry instance;
    return instance;
}

void IconRegistry::Register(const std::string& name, const std::string& svgSource) {
    std::lock_guard<std::mutex> lock(_mutex);
    _svgSources[name] = svgSource;
    // Clear cache if re-registering
    _cache.erase(name);
}

bool IconRegistry::Has(const std::string& name) const {
    std::lock_guard<std::mutex> lock(_mutex);
    return _svgSources.find(name) != _svgSources.end();
}

std::shared_ptr<const IconData> IconRegistry::Get(const std::string& name) {
    std::lock_guard<std::mutex> lock(_mutex);

    // Check cache first
    auto cacheIt = _cache.find(name);
    if (cacheIt != _cache.end()) {
        return cacheIt->second;
    }

    // Find source
    auto sourceIt = _svgSources.find(name);
    if (sourceIt == _svgSources.end()) {
        return nullptr;
    }

    // Parse and cache
    auto data = std::make_shared<IconData>(ParseSvg(sourceIt->second));
    _cache.emplace(name, data);
    return data;
}

std::vector<std::string> IconRegistry::GetNames() const {
    std::lock_guard<std::mutex> lock(_mutex);
    std::vector<std::string> names;
    names.reserve(_svgSources.size());
    for (const auto& [name, _] : _svgSources) {
        names.push_back(name);
    }
    return names;
}

void IconRegistry::Clear() {
    std::lock_guard<std::mutex> lock(_mutex);
    _svgSources.clear();
    _cache.clear();
}

std::string IconRegistry::ExtractAttribute(const std::string& element, const std::string& attrName) {
    // Look for attrName="value" or attrName='value'
    std::string pattern1 = attrName + "=\"";
    std::string pattern2 = attrName + "='";

    size_t pos = element.find(pattern1);
    char endChar = '"';
    if (pos == std::string::npos) {
        pos = element.find(pattern2);
        endChar = '\'';
    }

    if (pos == std::string::npos) {
        return "";
    }

    // Make sure this is actually the attribute name and not a suffix of another attribute
    // e.g., "stroke-width" should not match when looking for "width"
    if (pos > 0) {
        char preceding = element[pos - 1];
        if (preceding != ' ' && preceding != '\t' && preceding != '\n' && preceding != '\r') {
            // Try to find the next occurrence
            size_t searchFrom = pos + 1;
            while (true) {
                pos = element.find(pattern1, searchFrom);
                endChar = '"';
                if (pos == std::string::npos) {
                    pos = element.find(pattern2, searchFrom);
                    endChar = '\'';
                }
                if (pos == std::string::npos) return "";
                if (pos > 0) {
                    preceding = element[pos - 1];
                    if (preceding == ' ' || preceding == '\t' || preceding == '\n' || preceding == '\r') {
                        break;
                    }
                    searchFrom = pos + 1;
                } else {
                    break;
                }
            }
        }
    }

    pos += attrName.length() + 2; // Skip past attrName="
    size_t endPos = element.find(endChar, pos);
    if (endPos == std::string::npos) {
        return "";
    }

    return element.substr(pos, endPos - pos);
}

float IconRegistry::ExtractFloatAttr(const std::string& element, const std::string& attrName, float defaultValue) {
    std::string value = ExtractAttribute(element, attrName);
    if (value.empty()) {
        return defaultValue;
    }
    try {
        return std::stof(value);
    } catch (...) {
        return defaultValue;
    }
}

std::vector<Point> IconRegistry::ParsePoints(const std::string& pointsStr) {
    std::vector<Point> points;
    if (pointsStr.empty()) return points;

    // Points can be "x1,y1 x2,y2" or "x1 y1 x2 y2" or mixed separators
    std::vector<float> values;
    std::string current;

    for (size_t i = 0; i <= pointsStr.size(); i++) {
        char c = (i < pointsStr.size()) ? pointsStr[i] : ' ';
        if (c == ',' || c == ' ' || c == '\t' || c == '\n' || c == '\r') {
            if (!current.empty()) {
                try {
                    values.push_back(std::stof(current));
                } catch (...) {}
                current.clear();
            }
        } else {
            current += c;
        }
    }

    // Convert pairs of values to points
    for (size_t i = 0; i + 1 < values.size(); i += 2) {
        points.push_back(Point(values[i], values[i + 1]));
    }

    return points;
}

Color IconRegistry::ParseColor(const std::string& value, bool& outIsCurrentColor) {
    outIsCurrentColor = false;

    if (value.empty() || value == "none") {
        return Color::Transparent();
    }

    if (value == "currentColor") {
        outIsCurrentColor = true;
        return Color::Black(); // Placeholder, will be replaced at render time
    }

    // Hex color
    if (value[0] == '#') {
        return Color::FromHex(value);
    }

    // All 147 SVG/CSS Color Level 3 named colors + transparent
    // Case-insensitive lookup via static unordered_map
    {
        static const std::unordered_map<std::string, std::string> namedColors = {
            {"aliceblue", "#F0F8FF"},
            {"antiquewhite", "#FAEBD7"},
            {"aqua", "#00FFFF"},
            {"aquamarine", "#7FFFD4"},
            {"azure", "#F0FFFF"},
            {"beige", "#F5F5DC"},
            {"bisque", "#FFE4C4"},
            {"black", "#000000"},
            {"blanchedalmond", "#FFEBCD"},
            {"blue", "#0000FF"},
            {"blueviolet", "#8A2BE2"},
            {"brown", "#A52A2A"},
            {"burlywood", "#DEB887"},
            {"cadetblue", "#5F9EA0"},
            {"chartreuse", "#7FFF00"},
            {"chocolate", "#D2691E"},
            {"coral", "#FF7F50"},
            {"cornflowerblue", "#6495ED"},
            {"cornsilk", "#FFF8DC"},
            {"crimson", "#DC143C"},
            {"cyan", "#00FFFF"},
            {"darkblue", "#00008B"},
            {"darkcyan", "#008B8B"},
            {"darkgoldenrod", "#B8860B"},
            {"darkgray", "#A9A9A9"},
            {"darkgreen", "#006400"},
            {"darkgrey", "#A9A9A9"},
            {"darkkhaki", "#BDB76B"},
            {"darkmagenta", "#8B008B"},
            {"darkolivegreen", "#556B2F"},
            {"darkorange", "#FF8C00"},
            {"darkorchid", "#9932CC"},
            {"darkred", "#8B0000"},
            {"darksalmon", "#E9967A"},
            {"darkseagreen", "#8FBC8F"},
            {"darkslateblue", "#483D8B"},
            {"darkslategray", "#2F4F4F"},
            {"darkslategrey", "#2F4F4F"},
            {"darkturquoise", "#00CED1"},
            {"darkviolet", "#9400D3"},
            {"deeppink", "#FF1493"},
            {"deepskyblue", "#00BFFF"},
            {"dimgray", "#696969"},
            {"dimgrey", "#696969"},
            {"dodgerblue", "#1E90FF"},
            {"firebrick", "#B22222"},
            {"floralwhite", "#FFFAF0"},
            {"forestgreen", "#228B22"},
            {"fuchsia", "#FF00FF"},
            {"gainsboro", "#DCDCDC"},
            {"ghostwhite", "#F8F8FF"},
            {"gold", "#FFD700"},
            {"goldenrod", "#DAA520"},
            {"gray", "#808080"},
            {"green", "#008000"},
            {"greenyellow", "#ADFF2F"},
            {"grey", "#808080"},
            {"honeydew", "#F0FFF0"},
            {"hotpink", "#FF69B4"},
            {"indianred", "#CD5C5C"},
            {"indigo", "#4B0082"},
            {"ivory", "#FFFFF0"},
            {"khaki", "#F0E68C"},
            {"lavender", "#E6E6FA"},
            {"lavenderblush", "#FFF0F5"},
            {"lawngreen", "#7CFC00"},
            {"lemonchiffon", "#FFFACD"},
            {"lightblue", "#ADD8E6"},
            {"lightcoral", "#F08080"},
            {"lightcyan", "#E0FFFF"},
            {"lightgoldenrodyellow", "#FAFAD2"},
            {"lightgray", "#D3D3D3"},
            {"lightgreen", "#90EE90"},
            {"lightgrey", "#D3D3D3"},
            {"lightpink", "#FFB6C1"},
            {"lightsalmon", "#FFA07A"},
            {"lightseagreen", "#20B2AA"},
            {"lightskyblue", "#87CEFA"},
            {"lightslategray", "#778899"},
            {"lightslategrey", "#778899"},
            {"lightsteelblue", "#B0C4DE"},
            {"lightyellow", "#FFFFE0"},
            {"lime", "#00FF00"},
            {"limegreen", "#32CD32"},
            {"linen", "#FAF0E6"},
            {"magenta", "#FF00FF"},
            {"maroon", "#800000"},
            {"mediumaquamarine", "#66CDAA"},
            {"mediumblue", "#0000CD"},
            {"mediumorchid", "#BA55D3"},
            {"mediumpurple", "#9370DB"},
            {"mediumseagreen", "#3CB371"},
            {"mediumslateblue", "#7B68EE"},
            {"mediumspringgreen", "#00FA9A"},
            {"mediumturquoise", "#48D1CC"},
            {"mediumvioletred", "#C71585"},
            {"midnightblue", "#191970"},
            {"mintcream", "#F5FFFA"},
            {"mistyrose", "#FFE4E1"},
            {"moccasin", "#FFE4B5"},
            {"navajowhite", "#FFDEAD"},
            {"navy", "#000080"},
            {"oldlace", "#FDF5E6"},
            {"olive", "#808000"},
            {"olivedrab", "#6B8E23"},
            {"orange", "#FFA500"},
            {"orangered", "#FF4500"},
            {"orchid", "#DA70D6"},
            {"palegoldenrod", "#EEE8AA"},
            {"palegreen", "#98FB98"},
            {"paleturquoise", "#AFEEEE"},
            {"palevioletred", "#DB7093"},
            {"papayawhip", "#FFEFD5"},
            {"peachpuff", "#FFDAB9"},
            {"peru", "#CD853F"},
            {"pink", "#FFC0CB"},
            {"plum", "#DDA0DD"},
            {"powderblue", "#B0E0E6"},
            {"purple", "#800080"},
            {"rebeccapurple", "#663399"},
            {"red", "#FF0000"},
            {"rosybrown", "#BC8F8F"},
            {"royalblue", "#4169E1"},
            {"saddlebrown", "#8B4513"},
            {"salmon", "#FA8072"},
            {"sandybrown", "#F4A460"},
            {"seagreen", "#2E8B57"},
            {"seashell", "#FFF5EE"},
            {"sienna", "#A0522D"},
            {"silver", "#C0C0C0"},
            {"skyblue", "#87CEEB"},
            {"slateblue", "#6A5ACD"},
            {"slategray", "#708090"},
            {"slategrey", "#708090"},
            {"snow", "#FFFAFA"},
            {"springgreen", "#00FF7F"},
            {"steelblue", "#4682B4"},
            {"tan", "#D2B48C"},
            {"teal", "#008080"},
            {"thistle", "#D8BFD8"},
            {"tomato", "#FF6347"},
            {"transparent", "#00000000"},
            {"turquoise", "#40E0D0"},
            {"violet", "#EE82EE"},
            {"wheat", "#F5DEB3"},
            {"white", "#FFFFFF"},
            {"whitesmoke", "#F5F5F5"},
            {"yellow", "#FFFF00"},
            {"yellowgreen", "#9ACD32"},
        };

        // Case-insensitive: lowercase the input for lookup
        std::string lower = value;
        std::transform(lower.begin(), lower.end(), lower.begin(),
                       [](unsigned char c) { return std::tolower(c); });
        auto it = namedColors.find(lower);
        if (it != namedColors.end()) {
            return Color::FromHex(it->second);
        }
    }

    // rgb(r, g, b) or rgba(r, g, b, a)
    if (value.substr(0, 4) == "rgb(" || value.substr(0, 5) == "rgba(") {
        size_t start = value.find('(') + 1;
        size_t end = value.find(')');
        if (start != std::string::npos && end != std::string::npos) {
            std::string inner = value.substr(start, end - start);
            std::vector<float> values;
            std::stringstream ss(inner);
            std::string token;
            try {
                while (std::getline(ss, token, ',')) {
                    // Trim whitespace
                    token.erase(0, token.find_first_not_of(" \t"));
                    token.erase(token.find_last_not_of(" \t") + 1);
                    if (token.empty()) continue;
                    // Handle percentage
                    if (token.back() == '%') {
                        token.pop_back();
                        values.push_back(std::stof(token) / 100.0f);
                    } else {
                        float v = std::stof(token);
                        // RGB values are 0-255, alpha is 0-1
                        if (values.size() < 3) {
                            values.push_back(v / 255.0f);
                        } else {
                            values.push_back(v);
                        }
                    }
                }
            } catch (...) {
                return Color::Black(); // Malformed rgb() value
            }
            if (values.size() >= 3) {
                float a = values.size() >= 4 ? values[3] : 1.0f;
                return Color(values[0], values[1], values[2], a);
            }
        }
    }

    return Color::Black();
}

// SVG Transform Parsing (B3)

Mat3 IconRegistry::ParseTransform(const std::string& value) {
    Mat3 result = Mat3::Identity();
    if (value.empty()) return result;

    size_t pos = 0;
    while (pos < value.size()) {
        // Skip whitespace and commas
        while (pos < value.size() && (value[pos] == ' ' || value[pos] == ',' || value[pos] == '\t')) pos++;
        if (pos >= value.size()) break;

        // Find function name
        size_t nameStart = pos;
        while (pos < value.size() && value[pos] != '(') pos++;
        if (pos >= value.size()) break;

        std::string funcName = value.substr(nameStart, pos - nameStart);
        // Trim whitespace from function name
        funcName.erase(0, funcName.find_first_not_of(" \t"));
        funcName.erase(funcName.find_last_not_of(" \t") + 1);

        pos++; // Skip '('

        // Extract arguments until ')'
        size_t argsStart = pos;
        while (pos < value.size() && value[pos] != ')') pos++;
        if (pos >= value.size()) break;

        std::string argsStr = value.substr(argsStart, pos - argsStart);
        pos++; // Skip ')'

        // Parse comma/space-separated float arguments
        std::vector<float> args;
        std::string current;
        for (size_t i = 0; i <= argsStr.size(); i++) {
            char c = (i < argsStr.size()) ? argsStr[i] : ' ';
            if (c == ',' || c == ' ' || c == '\t') {
                if (!current.empty()) {
                    try {
                        args.push_back(std::stof(current));
                    } catch (...) {}
                    current.clear();
                }
            } else {
                current += c;
            }
        }

        // Apply transform function
        Mat3 t = Mat3::Identity();

        if (funcName == "translate") {
            float tx = args.size() > 0 ? args[0] : 0.0f;
            float ty = args.size() > 1 ? args[1] : 0.0f;
            t = Mat3::Translate(tx, ty);
        } else if (funcName == "scale") {
            float sx = args.size() > 0 ? args[0] : 1.0f;
            float sy = args.size() > 1 ? args[1] : sx;
            t = Mat3::Scale(sx, sy);
        } else if (funcName == "rotate") {
            float angleDeg = args.size() > 0 ? args[0] : 0.0f;
            float angleRad = angleDeg * static_cast<float>(M_PI) / 180.0f;
            if (args.size() >= 3) {
                // rotate(angle, cx, cy) = translate(cx,cy) * rotate(angle) * translate(-cx,-cy)
                float cx = args[1];
                float cy = args[2];
                t = Mat3::Translate(cx, cy) * Mat3::Rotate(angleRad) * Mat3::Translate(-cx, -cy);
            } else {
                t = Mat3::Rotate(angleRad);
            }
        } else if (funcName == "matrix") {
            if (args.size() >= 6) {
                // SVG matrix(a,b,c,d,e,f) maps to:
                // | a c e |
                // | b d f |
                // | 0 0 1 |
                // In our column-major format: m[0]=a, m[1]=b, m[3]=c, m[4]=d, m[6]=e, m[7]=f
                t.m[0] = args[0]; t.m[1] = args[1];
                t.m[3] = args[2]; t.m[4] = args[3];
                t.m[6] = args[4]; t.m[7] = args[5];
            }
        } else if (funcName == "skewX") {
            float angleDeg = args.size() > 0 ? args[0] : 0.0f;
            float angleRad = angleDeg * static_cast<float>(M_PI) / 180.0f;
            t.m[3] = std::tan(angleRad); // skewX only affects m[3]
        } else if (funcName == "skewY") {
            float angleDeg = args.size() > 0 ? args[0] : 0.0f;
            float angleRad = angleDeg * static_cast<float>(M_PI) / 180.0f;
            t.m[1] = std::tan(angleRad); // skewY only affects m[1]
        }

        // SVG "translate(10,20) rotate(45)" means: first rotate, then translate.
        // In matrix terms: translate * rotate * point. We accumulate left-to-right:
        // result = result * t  (each new transform is post-multiplied)
        result = result * t;
    }

    return result;
}

PathData IconRegistry::TransformPathData(const PathData& pathData, const Mat3& transform) {
    // Identity check - skip if no transform needed
    bool isIdentity = true;
    Mat3 id = Mat3::Identity();
    for (int i = 0; i < 9; i++) {
        if (std::abs(transform.m[i] - id.m[i]) > 1e-6f) {
            isIdentity = false;
            break;
        }
    }
    if (isIdentity) {
        return pathData;
    }

    PathData result;
    for (const auto& cmd : pathData.GetCommands()) {
        std::visit([&result, &transform](auto&& c) {
            using T = std::decay_t<decltype(c)>;

            if constexpr (std::is_same_v<T, MoveToCmd>) {
                Point p = transform.Transform(Point(c.x, c.y));
                result.MoveTo(p.x, p.y);
            } else if constexpr (std::is_same_v<T, LineToCmd>) {
                Point p = transform.Transform(Point(c.x, c.y));
                result.LineTo(p.x, p.y);
            } else if constexpr (std::is_same_v<T, QuadToCmd>) {
                Point cp = transform.Transform(Point(c.cpx, c.cpy));
                Point p = transform.Transform(Point(c.x, c.y));
                result.QuadTo(cp.x, cp.y, p.x, p.y);
            } else if constexpr (std::is_same_v<T, CubicToCmd>) {
                Point cp1 = transform.Transform(Point(c.cp1x, c.cp1y));
                Point cp2 = transform.Transform(Point(c.cp2x, c.cp2y));
                Point p = transform.Transform(Point(c.x, c.y));
                result.CubicTo(cp1.x, cp1.y, cp2.x, cp2.y, p.x, p.y);
            } else if constexpr (std::is_same_v<T, ArcToCmd>) {
                // For arcs, transform the endpoint and scale the radii
                Point p = transform.Transform(Point(c.x, c.y));
                // Extract scale factors from the matrix for radii
                float sx = std::sqrt(transform.m[0] * transform.m[0] + transform.m[1] * transform.m[1]);
                float sy = std::sqrt(transform.m[3] * transform.m[3] + transform.m[4] * transform.m[4]);
                // Check if the transform flips (determinant < 0), which inverts sweep
                float det = transform.m[0] * transform.m[4] - transform.m[1] * transform.m[3];
                bool sweep = det < 0 ? !c.sweep : c.sweep;
                // Extract rotation from the matrix
                float matRotation = std::atan2(transform.m[1], transform.m[0]);
                float newRotation = c.rotation + matRotation * 180.0f / static_cast<float>(M_PI);
                result.ArcTo(c.rx * sx, c.ry * sy, newRotation, c.largeArc, sweep, p.x, p.y);
            } else if constexpr (std::is_same_v<T, CloseCmd>) {
                result.Close();
            }
        }, cmd);
    }

    return result;
}

// Element End / Inner Content Helpers

size_t IconRegistry::FindElementEnd(const std::string& source, size_t tagStart, const std::string& tag) {
    // Check for self-closing element first: <tag ... />
    size_t pos = tagStart;
    while (pos < source.size()) {
        if (source[pos] == '>') {
            // Check if preceded by /
            if (pos > 0 && source[pos - 1] == '/') {
                return pos + 1; // Self-closing
            }
            // Not self-closing, find matching closing tag using FindInnerContent
            size_t innerStart, innerEnd;
            if (FindInnerContent(source, tagStart, tag, innerStart, innerEnd)) {
                std::string closeTag = "</" + tag + ">";
                return innerEnd + closeTag.size();
            }
            return pos + 1; // Fallback: treat as self-closing
        }
        pos++;
    }
    return std::string::npos;
}

bool IconRegistry::FindInnerContent(const std::string& source, size_t tagStart,
                                     const std::string& tag, size_t& innerStart, size_t& innerEnd) {
    // Find the end of the opening tag '>'
    size_t openEnd = source.find('>', tagStart);
    if (openEnd == std::string::npos) return false;

    // Check if self-closing
    if (openEnd > 0 && source[openEnd - 1] == '/') {
        return false; // Self-closing, no inner content
    }

    innerStart = openEnd + 1;

    // Find the matching closing tag, accounting for nested same-name tags
    std::string openTag = "<" + tag;
    std::string closeTag = "</" + tag + ">";
    int depth = 1;
    size_t pos = innerStart;

    while (depth > 0 && pos < source.size()) {
        size_t nextOpen = source.find(openTag, pos);
        size_t nextClose = source.find(closeTag, pos);

        if (nextClose == std::string::npos) return false; // Unmatched tag

        if (nextOpen != std::string::npos && nextOpen < nextClose) {
            // Verify it's actually an opening tag (not e.g. "<grey" when tag is "g")
            size_t afterName = nextOpen + openTag.size();
            if (afterName < source.size()) {
                char c = source[afterName];
                if (c == ' ' || c == '>' || c == '/' || c == '\t' || c == '\n') {
                    // Check if self-closing — don't increment depth
                    size_t tagEnd = source.find('>', nextOpen);
                    if (tagEnd != std::string::npos && tagEnd > 0 && source[tagEnd - 1] == '/') {
                        pos = tagEnd + 1;
                    } else {
                        depth++;
                        pos = nextOpen + openTag.size();
                    }
                    continue;
                }
            }
            // Not actually a matching open tag, skip it
            pos = nextOpen + 1;
        } else {
            depth--;
            if (depth == 0) {
                innerEnd = nextClose;
                return true;
            }
            pos = nextClose + closeTag.size();
        }
    }

    return false;
}

// Attribute Merging

SvgInheritedAttrs IconRegistry::MergeAttributes(const std::string& element, const SvgInheritedAttrs& inherited) {
    SvgInheritedAttrs result = inherited;

    // Check for style attribute first
    std::string style = ExtractAttribute(element, "style");

    // Parse fill
    std::string fill;
    if (!style.empty()) {
        size_t fillPos = style.find("fill:");
        if (fillPos != std::string::npos) {
            size_t valueStart = fillPos + 5;
            size_t valueEnd = style.find(';', valueStart);
            if (valueEnd == std::string::npos) valueEnd = style.length();
            fill = style.substr(valueStart, valueEnd - valueStart);
            fill.erase(0, fill.find_first_not_of(" \t"));
            fill.erase(fill.find_last_not_of(" \t") + 1);
        }
    }
    if (fill.empty()) {
        fill = ExtractAttribute(element, "fill");
    }
    if (!fill.empty()) {
        bool isCurrentColor = false;
        result.fill = ParseColor(fill, isCurrentColor);
        result.fillIsCurrentColor = isCurrentColor;
    }

    // Parse stroke (from style attribute — "stroke:" won't match "stroke-width:" etc.)
    std::string stroke;
    if (!style.empty()) {
        size_t strokePos = style.find("stroke:");
        if (strokePos != std::string::npos) {
            size_t valueStart = strokePos + 7;
            size_t valueEnd = style.find(';', valueStart);
            if (valueEnd == std::string::npos) valueEnd = style.length();
            stroke = style.substr(valueStart, valueEnd - valueStart);
            stroke.erase(0, stroke.find_first_not_of(" \t"));
            stroke.erase(stroke.find_last_not_of(" \t") + 1);
        }
    }
    if (stroke.empty()) {
        stroke = ExtractAttribute(element, "stroke");
    }
    if (!stroke.empty()) {
        bool isCurrentColor = false;
        result.stroke = ParseColor(stroke, isCurrentColor);
        result.strokeIsCurrentColor = isCurrentColor;
    }

    // Parse stroke-width
    std::string strokeWidth;
    if (!style.empty()) {
        size_t swPos = style.find("stroke-width:");
        if (swPos != std::string::npos) {
            size_t valueStart = swPos + 13;
            size_t valueEnd = style.find(';', valueStart);
            if (valueEnd == std::string::npos) valueEnd = style.length();
            strokeWidth = style.substr(valueStart, valueEnd - valueStart);
            strokeWidth.erase(0, strokeWidth.find_first_not_of(" \t"));
            strokeWidth.erase(strokeWidth.find_last_not_of(" \t") + 1);
        }
    }
    if (strokeWidth.empty()) {
        strokeWidth = ExtractAttribute(element, "stroke-width");
    }
    if (!strokeWidth.empty()) {
        try {
            result.strokeWidth = std::stof(strokeWidth);
        } catch (...) {}
    }

    // Parse stroke-linecap (check style attribute first, then XML attribute)
    std::string linecap;
    if (!style.empty()) {
        size_t lcPos = style.find("stroke-linecap:");
        if (lcPos != std::string::npos) {
            size_t valueStart = lcPos + 15;
            size_t valueEnd = style.find(';', valueStart);
            if (valueEnd == std::string::npos) valueEnd = style.length();
            linecap = style.substr(valueStart, valueEnd - valueStart);
            linecap.erase(0, linecap.find_first_not_of(" \t"));
            linecap.erase(linecap.find_last_not_of(" \t") + 1);
        }
    }
    if (linecap.empty()) {
        linecap = ExtractAttribute(element, "stroke-linecap");
    }
    if (linecap == "round") result.strokeCap = StrokeCap::Round;
    else if (linecap == "square") result.strokeCap = StrokeCap::Square;
    else if (linecap == "butt") result.strokeCap = StrokeCap::Butt;

    // Parse stroke-linejoin (check style attribute first, then XML attribute)
    std::string linejoin;
    if (!style.empty()) {
        size_t ljPos = style.find("stroke-linejoin:");
        if (ljPos != std::string::npos) {
            size_t valueStart = ljPos + 16;
            size_t valueEnd = style.find(';', valueStart);
            if (valueEnd == std::string::npos) valueEnd = style.length();
            linejoin = style.substr(valueStart, valueEnd - valueStart);
            linejoin.erase(0, linejoin.find_first_not_of(" \t"));
            linejoin.erase(linejoin.find_last_not_of(" \t") + 1);
        }
    }
    if (linejoin.empty()) {
        linejoin = ExtractAttribute(element, "stroke-linejoin");
    }
    if (linejoin == "round") result.strokeJoin = StrokeJoin::Round;
    else if (linejoin == "bevel") result.strokeJoin = StrokeJoin::Bevel;
    else if (linejoin == "miter") result.strokeJoin = StrokeJoin::Miter;

    // Parse fill-rule (check style attribute first, then XML attribute)
    std::string fillRuleStr;
    if (!style.empty()) {
        size_t frPos = style.find("fill-rule:");
        if (frPos != std::string::npos) {
            size_t valueStart = frPos + 10;
            size_t valueEnd = style.find(';', valueStart);
            if (valueEnd == std::string::npos) valueEnd = style.length();
            fillRuleStr = style.substr(valueStart, valueEnd - valueStart);
            fillRuleStr.erase(0, fillRuleStr.find_first_not_of(" \t"));
            fillRuleStr.erase(fillRuleStr.find_last_not_of(" \t") + 1);
        }
    }
    if (fillRuleStr.empty()) {
        fillRuleStr = ExtractAttribute(element, "fill-rule");
    }
    if (fillRuleStr == "evenodd") result.fillRule = FillRule::EvenOdd;
    else if (fillRuleStr == "nonzero") result.fillRule = FillRule::NonZero;

    return result;
}

IconPath IconRegistry::BuildIconPath(const PathData& pathData, const SvgInheritedAttrs& attrs, const Mat3& transform) {
    IconPath iconPath;

    // Apply transform to path data
    iconPath.pathData = TransformPathData(pathData, transform);

    iconPath.fill = attrs.fill;
    iconPath.fillIsCurrentColor = attrs.fillIsCurrentColor;
    iconPath.fillRule = attrs.fillRule;
    iconPath.stroke = attrs.stroke;
    iconPath.strokeIsCurrentColor = attrs.strokeIsCurrentColor;
    iconPath.strokeWidth = attrs.strokeWidth;
    iconPath.strokeCap = attrs.strokeCap;
    iconPath.strokeJoin = attrs.strokeJoin;

    return iconPath;
}

// Element Parsing

void IconRegistry::ParseElement(const std::string& tag, const std::string& element,
                                 const SvgInheritedAttrs& inherited, const Mat3& transform,
                                 std::vector<IconPath>& outPaths) {
    // Skip hidden elements
    std::string display = ExtractAttribute(element, "display");
    if (display == "none") return;
    std::string visibility = ExtractAttribute(element, "visibility");
    if (visibility == "hidden") return;

    // Merge this element's attributes with inherited
    SvgInheritedAttrs attrs = MergeAttributes(element, inherited);

    if (tag == "path") {
        std::string d = ExtractAttribute(element, "d");
        if (!d.empty()) {
            try {
                PathData pathData = PathParser::Parse(d);
                outPaths.push_back(BuildIconPath(pathData, attrs, transform));
            } catch (const std::runtime_error& e) {
                fprintf(stderr, "[IconRegistry] Skipping malformed path: %s\n", e.what());
            }
        }
    } else if (tag == "circle") {
        float cx = ExtractFloatAttr(element, "cx", 0.0f);
        float cy = ExtractFloatAttr(element, "cy", 0.0f);
        float r = ExtractFloatAttr(element, "r", 0.0f);
        if (r > 0) {
            PathData pathData;
            pathData.AddCircle(cx, cy, r);
            outPaths.push_back(BuildIconPath(pathData, attrs, transform));
        }
    } else if (tag == "ellipse") {
        float cx = ExtractFloatAttr(element, "cx", 0.0f);
        float cy = ExtractFloatAttr(element, "cy", 0.0f);
        float rx = ExtractFloatAttr(element, "rx", 0.0f);
        float ry = ExtractFloatAttr(element, "ry", 0.0f);
        if (rx > 0 && ry > 0) {
            PathData pathData;
            pathData.AddEllipse(cx, cy, rx, ry);
            outPaths.push_back(BuildIconPath(pathData, attrs, transform));
        }
    } else if (tag == "rect") {
        float x = ExtractFloatAttr(element, "x", 0.0f);
        float y = ExtractFloatAttr(element, "y", 0.0f);
        float w = ExtractFloatAttr(element, "width", 0.0f);
        float h = ExtractFloatAttr(element, "height", 0.0f);
        float rx = ExtractFloatAttr(element, "rx", 0.0f);
        float ry = ExtractFloatAttr(element, "ry", 0.0f);
        if (w > 0 && h > 0) {
            PathData pathData;
            float radius = std::max(rx, ry); // Use the larger of rx/ry as uniform radius
            if (radius > 0) {
                pathData.AddRoundRect(x, y, w, h, radius);
            } else {
                pathData.AddRect(x, y, w, h);
            }
            outPaths.push_back(BuildIconPath(pathData, attrs, transform));
        }
    } else if (tag == "line") {
        float x1 = ExtractFloatAttr(element, "x1", 0.0f);
        float y1 = ExtractFloatAttr(element, "y1", 0.0f);
        float x2 = ExtractFloatAttr(element, "x2", 0.0f);
        float y2 = ExtractFloatAttr(element, "y2", 0.0f);

        // Detect near-zero-length lines with round caps — SVG dot pattern
        // (e.g., Lucide's <line x1="12" y1="16" x2="12.01" y2="16"/> for exclamation dots)
        float dx = x2 - x1;
        float dy = y2 - y1;
        float lineLen = std::sqrt(dx * dx + dy * dy);
        bool isNearZero = lineLen < attrs.strokeWidth * 0.1f;

        if (isNearZero && attrs.strokeCap == StrokeCap::Round && attrs.strokeWidth > 0) {
            // Render as a filled circle centered at the midpoint
            float cx = (x1 + x2) * 0.5f;
            float cy = (y1 + y2) * 0.5f;
            float r = attrs.strokeWidth * 0.5f;
            PathData pathData;
            pathData.AddCircle(cx, cy, r);
            // Use stroke color as fill for the dot, clear stroke
            SvgInheritedAttrs dotAttrs = attrs;
            dotAttrs.fill = attrs.stroke;
            dotAttrs.fillIsCurrentColor = attrs.strokeIsCurrentColor;
            dotAttrs.stroke = Color::Transparent();
            dotAttrs.strokeIsCurrentColor = false;
            dotAttrs.strokeWidth = 0.0f;
            outPaths.push_back(BuildIconPath(pathData, dotAttrs, transform));
        } else {
            PathData pathData;
            pathData.MoveTo(x1, y1);
            pathData.LineTo(x2, y2);
            outPaths.push_back(BuildIconPath(pathData, attrs, transform));
        }
    } else if (tag == "polyline") {
        std::string pointsStr = ExtractAttribute(element, "points");
        auto points = ParsePoints(pointsStr);
        if (points.size() >= 2) {
            PathData pathData;
            pathData.MoveTo(points[0].x, points[0].y);
            for (size_t i = 1; i < points.size(); i++) {
                pathData.LineTo(points[i].x, points[i].y);
            }
            outPaths.push_back(BuildIconPath(pathData, attrs, transform));
        }
    } else if (tag == "polygon") {
        std::string pointsStr = ExtractAttribute(element, "points");
        auto points = ParsePoints(pointsStr);
        if (points.size() >= 2) {
            PathData pathData;
            pathData.MoveTo(points[0].x, points[0].y);
            for (size_t i = 1; i < points.size(); i++) {
                pathData.LineTo(points[i].x, points[i].y);
            }
            pathData.Close();
            outPaths.push_back(BuildIconPath(pathData, attrs, transform));
        }
    }
}

// Child Element Scanning

void IconRegistry::ParseChildElements(const std::string& svgSource, size_t regionStart, size_t regionEnd,
                                       const SvgInheritedAttrs& inherited, const Mat3& parentTransform,
                                       std::vector<IconPath>& outPaths, int depth) {
    // Guard against excessively deep nesting (malformed/adversarial SVG)
    if (depth > 32) return;

    // Known SVG element tags to look for
    static const std::vector<std::string> knownTags = {
        "path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "g"
    };

    size_t pos = regionStart;
    while (pos < regionEnd) {
        // Find the next '<' that starts an element
        size_t tagStart = svgSource.find('<', pos);
        if (tagStart == std::string::npos || tagStart >= regionEnd) break;

        // Skip comments and closing tags
        if (tagStart + 1 < svgSource.size()) {
            if (svgSource[tagStart + 1] == '/' || svgSource[tagStart + 1] == '!') {
                pos = tagStart + 1;
                continue;
            }
        }

        // Extract the tag name
        size_t nameStart = tagStart + 1;
        size_t nameEnd = nameStart;
        while (nameEnd < svgSource.size() && svgSource[nameEnd] != ' ' && svgSource[nameEnd] != '>'
               && svgSource[nameEnd] != '/' && svgSource[nameEnd] != '\t' && svgSource[nameEnd] != '\n') {
            nameEnd++;
        }
        std::string tagName = svgSource.substr(nameStart, nameEnd - nameStart);

        // Check if this is a known tag
        bool isKnown = false;
        for (const auto& known : knownTags) {
            if (tagName == known) {
                isKnown = true;
                break;
            }
        }

        if (!isKnown) {
            pos = tagStart + 1;
            continue;
        }

        // Find the end of the opening tag (including attributes)
        size_t openTagEnd = svgSource.find('>', tagStart);
        if (openTagEnd == std::string::npos || openTagEnd >= regionEnd) break;

        // Extract the full element opening tag for attribute parsing
        std::string elementStr = svgSource.substr(tagStart, openTagEnd - tagStart + 1);

        // Parse transform attribute on this element
        std::string transformStr = ExtractAttribute(elementStr, "transform");
        Mat3 elementTransform = parentTransform;
        if (!transformStr.empty()) {
            Mat3 localTransform = ParseTransform(transformStr);
            elementTransform = parentTransform * localTransform;
        }

        if (tagName == "g") {
            // Skip hidden groups
            std::string gDisplay = ExtractAttribute(elementStr, "display");
            std::string gVisibility = ExtractAttribute(elementStr, "visibility");
            if (gDisplay == "none" || gVisibility == "hidden") {
                size_t innerStart, innerEnd;
                if (FindInnerContent(svgSource, tagStart, "g", innerStart, innerEnd)) {
                    pos = innerEnd + 4;
                } else {
                    pos = openTagEnd + 1;
                }
                continue;
            }

            // <g> group: merge attributes and recurse into children
            SvgInheritedAttrs groupAttrs = MergeAttributes(elementStr, inherited);

            // Find inner content of the group
            size_t innerStart, innerEnd;
            if (FindInnerContent(svgSource, tagStart, "g", innerStart, innerEnd)) {
                ParseChildElements(svgSource, innerStart, innerEnd, groupAttrs, elementTransform, outPaths, depth + 1);
                // Skip past the closing </g> tag
                pos = innerEnd + 4; // "</g>"
            } else {
                // Self-closing <g/> - no children
                pos = openTagEnd + 1;
            }
        } else {
            // Shape element - parse it
            ParseElement(tagName, elementStr, inherited, elementTransform, outPaths);

            // Advance past this element
            if (openTagEnd > 0 && svgSource[openTagEnd - 1] == '/') {
                // Self-closing
                pos = openTagEnd + 1;
            } else {
                // Look for closing tag
                std::string closeTag = "</" + tagName + ">";
                size_t closePos = svgSource.find(closeTag, openTagEnd);
                if (closePos != std::string::npos && closePos < regionEnd) {
                    pos = closePos + closeTag.size();
                } else {
                    pos = openTagEnd + 1;
                }
            }
        }
    }
}

// Main SVG Parsing

IconData IconRegistry::ParseSvg(const std::string& svgSource) {
    IconData data;

    // Find <svg> element and extract viewBox
    size_t svgStart = svgSource.find("<svg");
    if (svgStart == std::string::npos) {
        return data;
    }

    size_t svgEnd = svgSource.find('>', svgStart);
    if (svgEnd == std::string::npos) {
        return data;
    }

    std::string svgElement = svgSource.substr(svgStart, svgEnd - svgStart + 1);

    // Parse viewBox
    std::string viewBox = ExtractAttribute(svgElement, "viewBox");
    if (!viewBox.empty()) {
        std::stringstream ss(viewBox);
        ss >> data.viewBoxX >> data.viewBoxY >> data.viewBoxWidth >> data.viewBoxHeight;
    } else {
        // Try width/height
        std::string widthStr = ExtractAttribute(svgElement, "width");
        std::string heightStr = ExtractAttribute(svgElement, "height");
        if (!widthStr.empty()) {
            try { data.viewBoxWidth = std::stof(widthStr); } catch (...) {}
        }
        if (!heightStr.empty()) {
            try { data.viewBoxHeight = std::stof(heightStr); } catch (...) {}
        }
    }

    // Build inherited attributes from <svg> element
    SvgInheritedAttrs rootAttrs;

    std::string defaultFill = ExtractAttribute(svgElement, "fill");
    std::string defaultStroke = ExtractAttribute(svgElement, "stroke");
    std::string defaultStrokeWidth = ExtractAttribute(svgElement, "stroke-width");
    std::string defaultStrokeLinecap = ExtractAttribute(svgElement, "stroke-linecap");
    std::string defaultStrokeLinejoin = ExtractAttribute(svgElement, "stroke-linejoin");

    if (!defaultFill.empty()) {
        rootAttrs.fill = ParseColor(defaultFill, rootAttrs.fillIsCurrentColor);
    }
    if (!defaultStroke.empty()) {
        rootAttrs.stroke = ParseColor(defaultStroke, rootAttrs.strokeIsCurrentColor);
    }
    if (!defaultStrokeWidth.empty()) {
        try { rootAttrs.strokeWidth = std::stof(defaultStrokeWidth); } catch (...) {}
    }
    if (defaultStrokeLinecap == "round") rootAttrs.strokeCap = StrokeCap::Round;
    else if (defaultStrokeLinecap == "square") rootAttrs.strokeCap = StrokeCap::Square;
    if (defaultStrokeLinejoin == "round") rootAttrs.strokeJoin = StrokeJoin::Round;
    else if (defaultStrokeLinejoin == "bevel") rootAttrs.strokeJoin = StrokeJoin::Bevel;

    // Find the end of the SVG content
    size_t svgClosePos = svgSource.find("</svg>", svgEnd);
    size_t contentEnd = (svgClosePos != std::string::npos) ? svgClosePos : svgSource.size();

    // Parse all child elements
    ParseChildElements(svgSource, svgEnd + 1, contentEnd, rootAttrs, Mat3::Identity(), data.paths);

    return data;
}

} // namespace magerie
