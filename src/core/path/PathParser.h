#pragma once

#include "path/PathData.h"
#include <string>

namespace magerie {

class PathParser {
public:
    // Parse SVG path string into PathData
    // Supports: M, L, H, V, Q, C, S, T, A, Z (and lowercase relative variants)
    static PathData Parse(const std::string& d);

private:
    PathParser(const std::string& d);

    PathData parse();

    // Parsing helpers
    void skipWhitespaceAndCommas();
    bool hasMore() const;
    char peek() const;
    char consume();
    float parseNumber();
    bool parseFlag();

    std::string _input;
    size_t _pos = 0;

    // Current state for relative commands
    float _currentX = 0.0f;
    float _currentY = 0.0f;
    float _subpathStartX = 0.0f;
    float _subpathStartY = 0.0f;

    // For smooth curve continuity
    float _lastControlX = 0.0f;
    float _lastControlY = 0.0f;
    char _lastCommand = 0;
};

} // namespace magerie
