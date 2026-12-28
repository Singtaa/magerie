#include "json/Json.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>

#if defined(_WIN32)
#include <locale.h>
#else
#include <locale.h>
#if defined(__APPLE__)
#include <xlocale.h>
#endif
#endif

namespace magerie::json {

namespace {

// strtod in the C locale whatever the process locale is: the grammar has
// already been checked, so this only converts.
double ToDoubleC(const char* s, char** end) {
#if defined(_WIN32)
    static _locale_t c = _create_locale(LC_NUMERIC, "C");
    return _strtod_l(s, end, c);
#else
    static locale_t c = newlocale(LC_NUMERIC_MASK, "C", (locale_t)0);
    return strtod_l(s, end, c);
#endif
}

class Parser {
public:
    Parser(std::string_view text, const ParseOptions& options) : _s(text), _options(options) {}

    bool Run(Value& out) {
        SkipWhitespace();
        if (!ParseValue(out, 0)) return false;
        SkipWhitespace();
        if (_i != _s.size()) return Fail("unexpected data after the value");
        return true;
    }

    // A top-level object, keeping each member's value as its source text.
    // Every value is still parsed in full, so the rules are Run's.
    bool RunMembers(std::vector<RawMember>& out) {
        SkipWhitespace();
        if (AtEnd() || Peek() != '{') return Fail("expected an object");
        _i++;
        SkipWhitespace();
        if (!AtEnd() && Peek() == '}') {
            _i++;
        } else {
            for (;;) {
                SkipWhitespace();
                if (AtEnd() || Peek() != '"') return Fail("expected a string key");
                std::string key;
                if (!ParseString(key)) return false;
                SkipWhitespace();
                if (AtEnd() || Peek() != ':') return Fail("expected ':'");
                _i++;
                SkipWhitespace();
                const size_t start = _i;
                Value v;
                if (!ParseValue(v, 1)) return false;
                out.push_back({ std::move(key), _s.substr(start, _i - start) });
                SkipWhitespace();
                if (AtEnd()) return Fail("unterminated object");
                if (Peek() == ',') { _i++; continue; }
                if (Peek() == '}') { _i++; break; }
                return Fail("expected ',' or '}'");
            }
        }
        SkipWhitespace();
        if (_i != _s.size()) return Fail("unexpected data after the value");
        return true;
    }

    ParseError error;

private:
    std::string_view _s;
    const ParseOptions& _options;
    size_t _i = 0;

    bool Fail(const char* message) {
        error.offset = _i;
        error.message = message;
        return false;
    }

    bool AtEnd() const { return _i >= _s.size(); }
    unsigned char Peek() const { return (unsigned char)_s[_i]; }

    void SkipWhitespace() {
        while (!AtEnd()) {
            const unsigned char c = Peek();
            if (c != ' ' && c != '\t' && c != '\n' && c != '\r') return;
            _i++;
        }
    }

    bool ParseValue(Value& out, int depth) {
        if (AtEnd()) return Fail("expected a value");
        switch (Peek()) {
            case '{': return ParseObject(out, depth + 1);
            case '[': return ParseArray(out, depth + 1);
            case '"': {
                std::string s;
                if (!ParseString(s)) return false;
                out = Value::MakeString(std::move(s));
                return true;
            }
            case 't': return ParseLiteral("true", Value::MakeBool(true), out);
            case 'f': return ParseLiteral("false", Value::MakeBool(false), out);
            case 'n': return ParseLiteral("null", Value::MakeNull(), out);
            default: {
                const unsigned char c = Peek();
                if (c == '-' || (c >= '0' && c <= '9')) return ParseNumber(out);
                return Fail("expected a value");
            }
        }
    }

    bool ParseLiteral(std::string_view word, Value value, Value& out) {
        if (_s.substr(_i, word.size()) != word) return Fail("invalid literal");
        _i += word.size();
        out = std::move(value);
        return true;
    }

    bool ParseObject(Value& out, int depth) {
        if (depth > _options.maxDepth) return Fail("nesting too deep");
        _i++;   // {
        std::vector<std::pair<std::string, Value>> members;
        SkipWhitespace();
        if (!AtEnd() && Peek() == '}') { _i++; out = Value::MakeObject(std::move(members)); return true; }
        for (;;) {
            SkipWhitespace();
            if (AtEnd() || Peek() != '"') return Fail("expected a string key");
            std::string key;
            if (!ParseString(key)) return false;
            SkipWhitespace();
            if (AtEnd() || Peek() != ':') return Fail("expected ':'");
            _i++;
            SkipWhitespace();
            Value v;
            if (!ParseValue(v, depth)) return false;
            members.emplace_back(std::move(key), std::move(v));
            SkipWhitespace();
            if (AtEnd()) return Fail("unterminated object");
            if (Peek() == ',') { _i++; continue; }
            if (Peek() == '}') { _i++; break; }
            return Fail("expected ',' or '}'");
        }
        out = Value::MakeObject(std::move(members));
        return true;
    }

    bool ParseArray(Value& out, int depth) {
        if (depth > _options.maxDepth) return Fail("nesting too deep");
        _i++;   // [
        std::vector<Value> items;
        SkipWhitespace();
        if (!AtEnd() && Peek() == ']') { _i++; out = Value::MakeArray(std::move(items)); return true; }
        for (;;) {
            SkipWhitespace();
            Value v;
            if (!ParseValue(v, depth)) return false;
            items.push_back(std::move(v));
            SkipWhitespace();
            if (AtEnd()) return Fail("unterminated array");
            if (Peek() == ',') { _i++; continue; }
            if (Peek() == ']') { _i++; break; }
            return Fail("expected ',' or ']'");
        }
        out = Value::MakeArray(std::move(items));
        return true;
    }

    bool ParseNumber(Value& out) {
        const size_t start = _i;
        auto digits = [&]() {
            const size_t from = _i;
            while (!AtEnd() && Peek() >= '0' && Peek() <= '9') _i++;
            return _i > from;
        };
        if (Peek() == '-') _i++;
        if (AtEnd()) return Fail("invalid number");
        if (Peek() == '0') {
            _i++;
        } else if (Peek() >= '1' && Peek() <= '9') {
            digits();
        } else {
            return Fail("invalid number");
        }
        if (!AtEnd() && Peek() == '.') {
            _i++;
            if (!digits()) return Fail("invalid number: no digits after '.'");
        }
        if (!AtEnd() && (Peek() == 'e' || Peek() == 'E')) {
            _i++;
            if (!AtEnd() && (Peek() == '+' || Peek() == '-')) _i++;
            if (!digits()) return Fail("invalid number: no digits in the exponent");
        }
        const std::string lexeme(_s.substr(start, _i - start));
        char* end = nullptr;
        const double v = ToDoubleC(lexeme.c_str(), &end);
        if (end != lexeme.c_str() + lexeme.size()) { _i = start; return Fail("invalid number"); }
        if (std::isinf(v)) { _i = start; return Fail("number too large for a double"); }
        out = Value::MakeNumber(v);
        return true;
    }

    static int HexDigit(unsigned char c) {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    }

    // Four hex digits after "\u", into `unit`.
    bool ReadHex4(unsigned& unit) {
        if (_i + 4 > _s.size()) return Fail("truncated \\u escape");
        unit = 0;
        for (int k = 0; k < 4; k++) {
            const int d = HexDigit((unsigned char)_s[_i + k]);
            if (d < 0) return Fail("invalid \\u escape");
            unit = unit * 16 + (unsigned)d;
        }
        _i += 4;
        return true;
    }

    static void AppendUtf8(std::string& out, unsigned cp) {
        if (cp < 0x80) {
            out += (char)cp;
        } else if (cp < 0x800) {
            out += (char)(0xC0 | (cp >> 6));
            out += (char)(0x80 | (cp & 0x3F));
        } else if (cp < 0x10000) {
            out += (char)(0xE0 | (cp >> 12));
            out += (char)(0x80 | ((cp >> 6) & 0x3F));
            out += (char)(0x80 | (cp & 0x3F));
        } else {
            out += (char)(0xF0 | (cp >> 18));
            out += (char)(0x80 | ((cp >> 12) & 0x3F));
            out += (char)(0x80 | ((cp >> 6) & 0x3F));
            out += (char)(0x80 | (cp & 0x3F));
        }
    }

    // One well-formed UTF-8 sequence starting at _i (a lead byte >= 0x80),
    // copied to `out`. The table is the Unicode Standard's (Table 3-7).
    bool CopyUtf8Sequence(std::string& out) {
        const unsigned char b0 = Peek();
        int extra = 0;
        unsigned char lo = 0x80, hi = 0xBF;   // range of the second byte
        if (b0 >= 0xC2 && b0 <= 0xDF) { extra = 1; }
        else if (b0 == 0xE0) { extra = 2; lo = 0xA0; }
        else if ((b0 >= 0xE1 && b0 <= 0xEC) || b0 == 0xEE || b0 == 0xEF) { extra = 2; }
        else if (b0 == 0xED) { extra = 2; hi = 0x9F; }   // no encoded surrogates
        else if (b0 == 0xF0) { extra = 3; lo = 0x90; }
        else if (b0 >= 0xF1 && b0 <= 0xF3) { extra = 3; }
        else if (b0 == 0xF4) { extra = 3; hi = 0x8F; }   // nothing past U+10FFFF
        else return Fail("invalid UTF-8");
        if (_i + (size_t)extra >= _s.size()) return Fail("truncated UTF-8");
        for (int k = 1; k <= extra; k++) {
            const unsigned char b = (unsigned char)_s[_i + k];
            const unsigned char kLo = k == 1 ? lo : 0x80, kHi = k == 1 ? hi : 0xBF;
            if (b < kLo || b > kHi) { _i += (size_t)k; return Fail("invalid UTF-8"); }
        }
        out.append(_s.substr(_i, (size_t)extra + 1));
        _i += (size_t)extra + 1;
        return true;
    }

    bool ParseString(std::string& out) {
        _i++;   // opening quote
        for (;;) {
            if (AtEnd()) return Fail("unterminated string");
            const unsigned char c = Peek();
            if (c == '"') { _i++; return true; }
            if (c < 0x20) return Fail("control character in a string");
            if (c >= 0x80) {
                if (!CopyUtf8Sequence(out)) return false;
                continue;
            }
            if (c != '\\') { out += (char)c; _i++; continue; }
            _i++;   // backslash
            if (AtEnd()) return Fail("unterminated escape");
            const unsigned char e = Peek();
            _i++;
            switch (e) {
                case '"': out += '"'; break;
                case '\\': out += '\\'; break;
                case '/': out += '/'; break;
                case 'b': out += '\b'; break;
                case 'f': out += '\f'; break;
                case 'n': out += '\n'; break;
                case 'r': out += '\r'; break;
                case 't': out += '\t'; break;
                case 'u': {
                    unsigned unit = 0;
                    if (!ReadHex4(unit)) return false;
                    if (unit >= 0xDC00 && unit <= 0xDFFF) return Fail("lone low surrogate");
                    if (unit >= 0xD800 && unit <= 0xDBFF) {
                        unsigned low = 0;
                        if (_i + 2 > _s.size() || _s[_i] != '\\' || _s[_i + 1] != 'u') return Fail("lone high surrogate");
                        _i += 2;
                        if (!ReadHex4(low)) return false;
                        if (low < 0xDC00 || low > 0xDFFF) return Fail("lone high surrogate");
                        unit = 0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00);
                    }
                    AppendUtf8(out, unit);
                    break;
                }
                default:
                    _i--;
                    return Fail("invalid escape");
            }
        }
    }
};

}  // namespace

const Value* Value::Find(std::string_view key) const {
    if (_type != Type::Object) return nullptr;
    for (auto it = _object.rbegin(); it != _object.rend(); ++it)
        if (it->first == key) return &it->second;
    return nullptr;
}

double Value::NumberOr(std::string_view key, double fallback) const {
    const Value* v = Find(key);
    return v && v->IsNumber() ? v->AsNumber() : fallback;
}

bool Value::BoolOr(std::string_view key, bool fallback) const {
    const Value* v = Find(key);
    return v && v->IsBool() ? v->AsBool() : fallback;
}

std::string Value::StringOr(std::string_view key, std::string_view fallback) const {
    const Value* v = Find(key);
    return v && v->IsString() ? v->AsString() : std::string(fallback);
}

const Value* Value::FindObject(std::string_view key) const {
    const Value* v = Find(key);
    return v && v->IsObject() ? v : nullptr;
}

const Value* Value::FindArray(std::string_view key) const {
    const Value* v = Find(key);
    return v && v->IsArray() ? v : nullptr;
}

bool Parse(std::string_view text, Value& out, ParseError* error, const ParseOptions& options) {
    Parser p(text, options);
    const bool ok = p.Run(out);
    if (!ok && error) *error = p.error;
    return ok;
}

std::string Quote(std::string_view text) {
    std::string out;
    out.reserve(text.size() + 2);
    out += '"';
    for (const char ch : text) {
        const unsigned char c = static_cast<unsigned char>(ch);
        if (c == '"' || c == '\\') {
            out += '\\';
            out += ch;
        } else if (c < 0x20) {
            static const char* hex = "0123456789abcdef";
            out += "\\u00";
            out += hex[c >> 4];
            out += hex[c & 0xf];
        } else {
            out += ch;
        }
    }
    out += '"';
    return out;
}

bool ParseObjectMembers(std::string_view text, std::vector<RawMember>& out, ParseError* error,
                        const ParseOptions& options) {
    Parser p(text, options);
    const bool ok = p.RunMembers(out);
    if (!ok && error) *error = p.error;
    return ok;
}

namespace {

void StringifyInto(const Value& v, std::string& out, int depth) {
    switch (v.type()) {
        case Type::Null: out += "null"; return;
        case Type::Bool: out += v.AsBool() ? "true" : "false"; return;
        case Type::Number: {
            const double d = v.AsNumber();
            if (!std::isfinite(d)) {
                out += "null";
                return;
            }
            char buf[32];
            if (d == std::floor(d) && std::fabs(d) < 1e15) std::snprintf(buf, sizeof buf, "%.0f", d);
            else std::snprintf(buf, sizeof buf, "%.17g", d);
            // A comma locale's decimal point back to JSON's.
            for (char* c = buf; *c; ++c) if (*c == ',') *c = '.';
            out += buf;
            return;
        }
        case Type::String: out += Quote(v.AsString()); return;
        case Type::Array: {
            out += '[';
            for (size_t i = 0; i < v.AsArray().size(); ++i) {
                if (i) out += ',';
                if (depth < 64) StringifyInto(v.AsArray()[i], out, depth + 1); else out += "null";
            }
            out += ']';
            return;
        }
        case Type::Object: {
            out += '{';
            for (size_t i = 0; i < v.AsObject().size(); ++i) {
                if (i) out += ',';
                out += Quote(v.AsObject()[i].first);
                out += ':';
                if (depth < 64) StringifyInto(v.AsObject()[i].second, out, depth + 1); else out += "null";
            }
            out += '}';
            return;
        }
    }
}

}  // namespace

std::string Stringify(const Value& value) {
    std::string out;
    StringifyInto(value, out, 0);
    return out;
}

}  // namespace magerie::json
