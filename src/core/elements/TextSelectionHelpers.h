#pragma once

#include <string>
#include <cstddef>
#include <cstdint>
#include <algorithm>

namespace magerie {

// Shared UTF-8 and word boundary helpers for text selection
// Used by both TextInputElement and TextElement

namespace TextSelection {

// Double/triple click timing
static constexpr double DOUBLE_CLICK_THRESHOLD_MS = 500.0;

// UTF-8 boundary helpers
inline size_t PrevCharBoundary(const std::string& text, size_t pos) {
    if (pos == 0) return 0;
    pos--;
    while (pos > 0 && (static_cast<unsigned char>(text[pos]) & 0xC0) == 0x80) {
        pos--;
    }
    return pos;
}

inline size_t NextCharBoundary(const std::string& text, size_t pos) {
    if (pos >= text.size()) return text.size();
    unsigned char c = static_cast<unsigned char>(text[pos]);
    if ((c & 0x80) == 0) return pos + 1;
    if ((c & 0xE0) == 0xC0) return std::min(pos + 2, text.size());
    if ((c & 0xF0) == 0xE0) return std::min(pos + 3, text.size());
    if ((c & 0xF8) == 0xF0) return std::min(pos + 4, text.size());
    return pos + 1;
}

// Round a byte offset DOWN to the start of the character it falls in, so a
// cursor or selection end can never sit inside a multi-byte character (a
// prefix cut there is not valid UTF-8, and the text engines refuse it).
inline size_t SnapToCharBoundary(const std::string& text, size_t pos) {
    if (pos >= text.size()) return text.size();
    while (pos > 0 && (static_cast<unsigned char>(text[pos]) & 0xC0) == 0x80) pos--;
    return pos;
}

// JS strings index in UTF-16 code units; native text is UTF-8 bytes. The JS
// bindings convert at the boundary with these two (a field case: a
// selection of "0°".length = 2 landed inside the two-byte "°").
inline size_t ByteOffsetFromUTF16(const std::string& text, size_t units) {
    size_t pos = 0, count = 0;
    while (pos < text.size()) {
        unsigned char c = static_cast<unsigned char>(text[pos]);
        const size_t w = ((c & 0xF8) == 0xF0) ? 2 : 1;   // 4-byte UTF-8 = a surrogate pair
        if (count + w > units) break;   // an index inside a pair rounds down
        count += w;
        pos = NextCharBoundary(text, pos);
    }
    return pos;
}

inline size_t UTF16FromByteOffset(const std::string& text, size_t bytes) {
    size_t pos = 0, count = 0;
    const size_t end = std::min(bytes, text.size());
    while (pos < end) {
        unsigned char c = static_cast<unsigned char>(text[pos]);
        count += ((c & 0xF8) == 0xF0) ? 2 : 1;
        pos = NextCharBoundary(text, pos);
    }
    return count;
}

// Word boundary helpers
inline bool IsWordChar(char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
           (c >= '0' && c <= '9') || c == '_';
}

// Word moves: same classes and stops as js/src/utils/wordNav.ts, so a
// TextInput and the JS editors agree.
enum class WordClass { Space, Word, Punct };

// Right lands at the word's End (macOS) or the next word's Start (Windows).
enum class WordStop { End, Start };

inline WordStop PlatformWordStop() {
#if defined(_WIN32)
    return WordStop::Start;
#else
    return WordStop::End;
#endif
}

inline uint32_t CodePointAt(const std::string& text, size_t pos) {
    const unsigned char c = static_cast<unsigned char>(text[pos]);
    const size_t n = NextCharBoundary(text, pos) - pos;
    if (n == 1) return c;
    uint32_t cp = c & (0xFF >> (n + 1));
    for (size_t i = 1; i < n; i++) cp = (cp << 6) | (static_cast<unsigned char>(text[pos + i]) & 0x3F);
    return cp;
}

inline bool IsSpaceCodePoint(uint32_t c) {
    if (c < 128) return c == 32 || (c >= 9 && c <= 13);
    return c == 0x85 || c == 0xA0 || c == 0x1680 || (c >= 0x2000 && c <= 0x200A) || c == 0x2028 ||
           c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000 || c == 0xFEFF;
}

// Non-ASCII non-space is Word, so accented and CJK text reads as words.
inline WordClass WordClassAt(const std::string& text, size_t pos) {
    const uint32_t c = CodePointAt(text, pos);
    if (IsSpaceCodePoint(c)) return WordClass::Space;
    if (c >= 128) return WordClass::Word;
    return IsWordChar(static_cast<char>(c)) ? WordClass::Word : WordClass::Punct;
}

// Back over whitespace, then over one run of a class.
inline size_t WordLeft(const std::string& text, size_t pos) {
    pos = SnapToCharBoundary(text, pos);
    while (pos > 0 && WordClassAt(text, PrevCharBoundary(text, pos)) == WordClass::Space) pos = PrevCharBoundary(text, pos);
    if (pos == 0) return 0;
    const WordClass cls = WordClassAt(text, PrevCharBoundary(text, pos));
    while (pos > 0 && WordClassAt(text, PrevCharBoundary(text, pos)) == cls) pos = PrevCharBoundary(text, pos);
    return pos;
}

// End: over whitespace, then one run. Start: over one run, then whitespace.
inline size_t WordRight(const std::string& text, size_t pos, WordStop stop) {
    pos = SnapToCharBoundary(text, pos);
    const size_t len = text.size();
    if (stop == WordStop::End) while (pos < len && WordClassAt(text, pos) == WordClass::Space) pos = NextCharBoundary(text, pos);
    if (pos == len) return len;
    const WordClass cls = WordClassAt(text, pos);
    if (cls != WordClass::Space) while (pos < len && WordClassAt(text, pos) == cls) pos = NextCharBoundary(text, pos);
    if (stop == WordStop::Start) while (pos < len && WordClassAt(text, pos) == WordClass::Space) pos = NextCharBoundary(text, pos);
    return pos;
}

// Line range at position - returns [start, end) byte range, including trailing
// newline if present. Used for triple-click and line-drag selection.
inline void LineRangeAt(const std::string& text, size_t pos, size_t& outStart, size_t& outEnd) {
    pos = std::min(pos, text.size());
    size_t lineStart = pos;
    while (lineStart > 0 && text[lineStart - 1] != '\n') lineStart--;
    size_t lineEnd = pos;
    while (lineEnd < text.size() && text[lineEnd] != '\n') lineEnd++;
    if (lineEnd < text.size() && text[lineEnd] == '\n') lineEnd++;
    outStart = lineStart;
    outEnd = lineEnd;
}

// Select word at position - returns [start, end) byte range
inline void SelectWordAt(const std::string& text, size_t pos, size_t& outStart, size_t& outEnd) {
    if (text.empty()) {
        outStart = outEnd = 0;
        return;
    }
    pos = std::min(pos, text.size());

    size_t wordStart = pos;
    size_t wordEnd = pos;

    // Move backward to find word start
    while (wordStart > 0) {
        size_t prevPos = PrevCharBoundary(text, wordStart);
        if (!IsWordChar(text[prevPos])) break;
        wordStart = prevPos;
    }

    // Move forward to find word end
    while (wordEnd < text.size()) {
        if (!IsWordChar(text[wordEnd])) break;
        wordEnd = NextCharBoundary(text, wordEnd);
    }

    // If clicked on whitespace, select the whitespace char
    if (wordStart == wordEnd && pos < text.size()) {
        wordStart = pos;
        wordEnd = NextCharBoundary(text, pos);
    }

    outStart = wordStart;
    outEnd = wordEnd;
}

} // namespace TextSelection
} // namespace magerie
