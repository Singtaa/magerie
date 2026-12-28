#pragma once

// The core's one JSON reader (#819). Strict RFC 8259 over UTF-8 bytes into a
// small value tree; malformed input is rejected with the byte offset where it
// stops being JSON, never repaired or guessed at.
//
// Pinned by js/tests/core-json.test.tsx against the JSONTestSuite cases
// (js/tests/fixtures/json-test-suite): every y_ case parses (to the same value
// JSON.parse gives), every n_ case is rejected, and the i_ cases follow the
// rules below.
//
// Rules where RFC 8259 leaves a choice (the i_ cases):
//   - Input is UTF-8 without a byte order mark. A BOM, UTF-16, and any invalid
//     UTF-8 (overlong forms, encoded surrogates, code points past U+10FFFF,
//     stray or truncated continuation bytes) are rejected. Strings decode to
//     UTF-8, so a \u escape that leaves a lone surrogate is rejected too.
//   - A number is any number the grammar allows, rounded to the nearest
//     double; one too large for a double (it would read as infinity, which no
//     JSON writer we have emits) is rejected. Underflow reads as 0.
//   - Nesting deeper than ParseOptions::maxDepth (default 128) is rejected.
//   - A repeated object key keeps every pair in order; Find returns the last,
//     as JSON.parse does.
//
// Consumers: the video descriptor and export settings (src/core/video), the
// native executors' params (src/core/pipeline/ExecutorRegistry.cpp), and the
// settings file (src/core/settings, through ParseObjectMembers).

#include <cstddef>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace magerie::json {

enum class Type { Null, Bool, Number, String, Array, Object };

class Value {
public:
    Value() = default;

    Type type() const { return _type; }
    bool IsNull() const { return _type == Type::Null; }
    bool IsBool() const { return _type == Type::Bool; }
    bool IsNumber() const { return _type == Type::Number; }
    bool IsString() const { return _type == Type::String; }
    bool IsArray() const { return _type == Type::Array; }
    bool IsObject() const { return _type == Type::Object; }

    bool AsBool() const { return _bool; }
    double AsNumber() const { return _number; }
    const std::string& AsString() const { return _string; }
    const std::vector<Value>& AsArray() const { return _array; }
    const std::vector<std::pair<std::string, Value>>& AsObject() const { return _object; }

    // Object member by key (the last one when the key repeats); null when this
    // is not an object or has no such key.
    const Value* Find(std::string_view key) const;

    // Typed member reads with a fallback for an absent key or another type.
    double NumberOr(std::string_view key, double fallback) const;
    bool BoolOr(std::string_view key, bool fallback) const;
    std::string StringOr(std::string_view key, std::string_view fallback) const;
    // The member if it is an object / array, else null.
    const Value* FindObject(std::string_view key) const;
    const Value* FindArray(std::string_view key) const;

    static Value MakeNull() { return Value(); }
    static Value MakeBool(bool b) { Value v; v._type = Type::Bool; v._bool = b; return v; }
    static Value MakeNumber(double n) { Value v; v._type = Type::Number; v._number = n; return v; }
    static Value MakeString(std::string s) { Value v; v._type = Type::String; v._string = std::move(s); return v; }
    static Value MakeArray(std::vector<Value> a) { Value v; v._type = Type::Array; v._array = std::move(a); return v; }
    static Value MakeObject(std::vector<std::pair<std::string, Value>> o) {
        Value v; v._type = Type::Object; v._object = std::move(o); return v;
    }

private:
    Type _type = Type::Null;
    bool _bool = false;
    double _number = 0;
    std::string _string;
    std::vector<Value> _array;
    std::vector<std::pair<std::string, Value>> _object;
};

struct ParseError {
    size_t offset = 0;          // byte offset into the input
    std::string message;
};

struct ParseOptions {
    int maxDepth = 128;
};

// Parses all of `text` (surrounding whitespace allowed). False on any error,
// with `error` (when given) set; `out` is then unspecified.
bool Parse(std::string_view text, Value& out, ParseError* error = nullptr, const ParseOptions& options = {});

// A top-level object's members with each value's exact source text, for a
// caller that stores values verbatim (Settings keeps every setting as the
// JSON text JS wrote). The whole text is checked by the same rules as Parse,
// so a member is only returned from input Parse accepts. Repeated keys are
// all kept, in order. False when the text is not an object or does not parse;
// `out` is then unspecified. Each `value` views `text`.
struct RawMember {
    std::string key;
    std::string_view value;
};
bool ParseObjectMembers(std::string_view text, std::vector<RawMember>& out, ParseError* error = nullptr,
                        const ParseOptions& options = {});

// The JSON string literal for UTF-8 `text`, quotes included: `"` and `\`
// escaped, control characters as \u00XX, everything else (UTF-8 included) as
// is. For native code that builds a small fixed shape by hand.
std::string Quote(std::string_view text);

// `value` as compact JSON text: Parse reads it back to an equal Value.
// Numbers print with 17 significant digits (a whole number as one), a
// non-finite number as null.
std::string Stringify(const Value& value);

}  // namespace magerie::json
