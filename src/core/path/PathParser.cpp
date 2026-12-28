#include "path/PathParser.h"
#include <cctype>
#include <cmath>
#include <stdexcept>

namespace magerie {

PathData PathData::FromString(const std::string& d) {
    return PathParser::Parse(d);
}

PathParser::PathParser(const std::string& d) : _input(d) {}

PathData PathParser::Parse(const std::string& d) {
    PathParser parser(d);
    return parser.parse();
}

void PathParser::skipWhitespaceAndCommas() {
    while (_pos < _input.size()) {
        char c = _input[_pos];
        if (c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == ',') {
            _pos++;
        } else {
            break;
        }
    }
}

bool PathParser::hasMore() const {
    return _pos < _input.size();
}

char PathParser::peek() const {
    if (_pos >= _input.size()) return 0;
    return _input[_pos];
}

char PathParser::consume() {
    if (_pos >= _input.size()) return 0;
    return _input[_pos++];
}

float PathParser::parseNumber() {
    skipWhitespaceAndCommas();

    if (!hasMore()) {
        throw std::runtime_error("Expected number but reached end of path");
    }

    size_t start = _pos;

    // Optional sign
    if (peek() == '+' || peek() == '-') {
        _pos++;
    }

    // Integer part
    while (hasMore() && std::isdigit(peek())) {
        _pos++;
    }

    // Decimal part
    if (hasMore() && peek() == '.') {
        _pos++;
        while (hasMore() && std::isdigit(peek())) {
            _pos++;
        }
    }

    // Exponent part
    if (hasMore() && (peek() == 'e' || peek() == 'E')) {
        _pos++;
        if (hasMore() && (peek() == '+' || peek() == '-')) {
            _pos++;
        }
        while (hasMore() && std::isdigit(peek())) {
            _pos++;
        }
    }

    if (_pos == start) {
        throw std::runtime_error("Invalid number in path");
    }

    return std::stof(_input.substr(start, _pos - start));
}

bool PathParser::parseFlag() {
    skipWhitespaceAndCommas();
    char c = consume();
    if (c == '0') return false;
    if (c == '1') return true;
    throw std::runtime_error("Expected flag (0 or 1) in arc command");
}

PathData PathParser::parse() {
    PathData path;

    while (hasMore()) {
        skipWhitespaceAndCommas();
        if (!hasMore()) break;

        char cmd = consume();
        bool relative = std::islower(cmd);
        cmd = std::toupper(cmd);

        // Process command with potentially multiple coordinate sets
        do {
            skipWhitespaceAndCommas();

            switch (cmd) {
                case 'M': {
                    float x = parseNumber();
                    float y = parseNumber();
                    if (relative) {
                        x += _currentX;
                        y += _currentY;
                    }
                    path.MoveTo(x, y);
                    _currentX = x;
                    _currentY = y;
                    _subpathStartX = x;
                    _subpathStartY = y;
                    // After first M, subsequent coordinates are treated as L
                    cmd = 'L';
                    _lastCommand = 'M';
                    break;
                }

                case 'L': {
                    float x = parseNumber();
                    float y = parseNumber();
                    if (relative) {
                        x += _currentX;
                        y += _currentY;
                    }
                    path.LineTo(x, y);
                    _currentX = x;
                    _currentY = y;
                    _lastCommand = 'L';
                    break;
                }

                case 'H': {
                    float x = parseNumber();
                    if (relative) {
                        x += _currentX;
                    }
                    path.LineTo(x, _currentY);
                    _currentX = x;
                    _lastCommand = 'H';
                    break;
                }

                case 'V': {
                    float y = parseNumber();
                    if (relative) {
                        y += _currentY;
                    }
                    path.LineTo(_currentX, y);
                    _currentY = y;
                    _lastCommand = 'V';
                    break;
                }

                case 'Q': {
                    float cpx = parseNumber();
                    float cpy = parseNumber();
                    float x = parseNumber();
                    float y = parseNumber();
                    if (relative) {
                        cpx += _currentX;
                        cpy += _currentY;
                        x += _currentX;
                        y += _currentY;
                    }
                    path.QuadTo(cpx, cpy, x, y);
                    _lastControlX = cpx;
                    _lastControlY = cpy;
                    _currentX = x;
                    _currentY = y;
                    _lastCommand = 'Q';
                    break;
                }

                case 'T': {
                    // Smooth quadratic: control point is reflection of previous
                    float cpx = _currentX;
                    float cpy = _currentY;
                    if (_lastCommand == 'Q' || _lastCommand == 'T') {
                        cpx = 2 * _currentX - _lastControlX;
                        cpy = 2 * _currentY - _lastControlY;
                    }
                    float x = parseNumber();
                    float y = parseNumber();
                    if (relative) {
                        x += _currentX;
                        y += _currentY;
                    }
                    path.QuadTo(cpx, cpy, x, y);
                    _lastControlX = cpx;
                    _lastControlY = cpy;
                    _currentX = x;
                    _currentY = y;
                    _lastCommand = 'T';
                    break;
                }

                case 'C': {
                    float cp1x = parseNumber();
                    float cp1y = parseNumber();
                    float cp2x = parseNumber();
                    float cp2y = parseNumber();
                    float x = parseNumber();
                    float y = parseNumber();
                    if (relative) {
                        cp1x += _currentX;
                        cp1y += _currentY;
                        cp2x += _currentX;
                        cp2y += _currentY;
                        x += _currentX;
                        y += _currentY;
                    }
                    path.CubicTo(cp1x, cp1y, cp2x, cp2y, x, y);
                    _lastControlX = cp2x;
                    _lastControlY = cp2y;
                    _currentX = x;
                    _currentY = y;
                    _lastCommand = 'C';
                    break;
                }

                case 'S': {
                    // Smooth cubic: first control point is reflection of previous
                    float cp1x = _currentX;
                    float cp1y = _currentY;
                    if (_lastCommand == 'C' || _lastCommand == 'S') {
                        cp1x = 2 * _currentX - _lastControlX;
                        cp1y = 2 * _currentY - _lastControlY;
                    }
                    float cp2x = parseNumber();
                    float cp2y = parseNumber();
                    float x = parseNumber();
                    float y = parseNumber();
                    if (relative) {
                        cp2x += _currentX;
                        cp2y += _currentY;
                        x += _currentX;
                        y += _currentY;
                    }
                    path.CubicTo(cp1x, cp1y, cp2x, cp2y, x, y);
                    _lastControlX = cp2x;
                    _lastControlY = cp2y;
                    _currentX = x;
                    _currentY = y;
                    _lastCommand = 'S';
                    break;
                }

                case 'A': {
                    float rx = parseNumber();
                    float ry = parseNumber();
                    float rotation = parseNumber() * (3.14159265358979323846f / 180.0f);  // degrees to radians
                    bool largeArc = parseFlag();
                    bool sweep = parseFlag();
                    float x = parseNumber();
                    float y = parseNumber();
                    if (relative) {
                        x += _currentX;
                        y += _currentY;
                    }
                    path.ArcTo(rx, ry, rotation, largeArc, sweep, x, y);
                    _currentX = x;
                    _currentY = y;
                    _lastCommand = 'A';
                    break;
                }

                case 'Z': {
                    path.Close();
                    _currentX = _subpathStartX;
                    _currentY = _subpathStartY;
                    _lastCommand = 'Z';
                    break;
                }

                default:
                    throw std::runtime_error(std::string("Unknown path command: ") + cmd);
            }

            skipWhitespaceAndCommas();

        } while (cmd != 'Z' && hasMore() && !std::isalpha(peek()));
    }

    return path;
}

} // namespace magerie
