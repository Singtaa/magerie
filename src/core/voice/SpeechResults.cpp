#include "voice/SpeechResults.h"

#include "json/Json.h"

#include <algorithm>
#include <cmath>

namespace magerie {

namespace {

constexpr char kWordStart = ' ';
constexpr double kFrameMs = SpeechLoudness::kFrameMs;
// Quiet given to the decoder after a part, so the words still in it come out.
constexpr int kTailSeconds = 1;
// A word's last token to its end; the next word ends it sooner.
constexpr double kWordTailMs = 300;
// How far past a first word's guessed start the voice is looked for (as the Mac's).
constexpr double kVolatileReachMs = 3000;
// Talk with no pause: words this long open come final at the next quiet between
// two words (after the first one's tail), or at the last whole word.
constexpr double kLongMs = 45000;
constexpr double kLongGapMs = 200;
constexpr double kLongestMs = 80000;

char Lower(char c) { return c >= 'A' && c <= 'Z' ? static_cast<char>(c - 'A' + 'a') : c; }
char Upper(char c) { return c >= 'a' && c <= 'z' ? static_cast<char>(c - 'a' + 'A') : c; }

// The model writes capitals only: small letters, but for "I" and what hangs on it.
std::string Cased(std::string word) {
    std::transform(word.begin(), word.end(), word.begin(), Lower);
    if (word == "i" || word.rfind("i'", 0) == 0) word[0] = 'I';
    return word;
}

std::string Quoted(const std::string& s) { return json::Quote(s); }

} // namespace

SpeechResults::SpeechResults(ISpeechDecoder& decoder, int rate, double lateMs, std::function<void(const std::string&)> send)
    : _decoder(decoder), _rate(rate), _lateMs(lateMs), _send(std::move(send)), _loud(rate) {}

void SpeechResults::SetClock(double ms) {
    // No word still open is in the stretches before.
    if (!_inPart) _offsets.clear();
    _offsets.emplace_back(HeardMs(), ms - HeardMs());
}

void SpeechResults::Feed(const float* samples, size_t count) {
    if (count == 0) return;
    if (!_inPart) {
        _inPart = true;
        _partFrom = HeardMs();
        if (_partOver) _decoder.NextPart();
        _partOver = false;
    }
    for (size_t i = 0; i < count;) i += _loud.Take(samples + i, count - i);
    _samples += count;
    _decoder.Accept(_floor.Fill(samples, count), count, _rate);
    Read();
    if (_decoder.AtPause()) {
        Flush();
        _decoder.NextSentence();
        _closed = 0;
    } else {
        CloseLong();
    }
}

void SpeechResults::EndPart() {
    if (!_inPart) return;
    const std::vector<float> quiet(static_cast<size_t>(_rate) * kTailSeconds, 0.0f);
    _decoder.Finish(_floor.Fill(quiet.data(), quiet.size()), quiet.size());
    Read();
    Flush();
    _closed = 0;
    _inPart = false;
    _partOver = true;
}

// The decoder's tokens as words, and the text so far when it changed.
void SpeechResults::Read() {
    std::vector<Word> words;
    for (const SpeechToken& token : _decoder.Tokens()) {
        const bool opens = !token.text.empty() && token.text.front() == kWordStart;
        const double said = _partFrom + std::max(0.0, token.ms - _lateMs);
        if (opens || words.empty()) words.push_back({"", said, 0});
        words.back().text += opens ? token.text.substr(1) : token.text;
        words.back().end = std::max(words.back().begin, std::min(said + kWordTailMs, HeardMs()));
    }
    words.erase(std::remove_if(words.begin(), words.end(), [](const Word& w) { return w.text.empty(); }), words.end());
    for (size_t i = 0; i < words.size(); ++i) {
        words[i].text = Cased(std::move(words[i].text));
        if (i == 0) words[i].text[0] = Upper(words[i].text[0]);
        if (i + 1 < words.size()) words[i].end = std::min(words[i].end, std::max(words[i].begin, words[i + 1].begin));
    }
    words.erase(words.begin(), words.begin() + static_cast<std::ptrdiff_t>(std::min(_closed, words.size())));
    _words = std::move(words);
    Show();
}

void SpeechResults::Show() {
    std::string text;
    for (const Word& word : _words) text += (text.empty() ? "" : " ") + word.text;
    if (text.empty() || text == _shown) return;
    _shown = text;
    const double first = _words.front().begin;
    _send("{\"kind\":\"volatile\",\"text\":" + Quoted(text) + ",\"start\":" + std::to_string(Start(first, first + kVolatileReachMs, _loud.Voiced())) + "}");
}

// Talk with no pause: its older words come final. Always where a next word has
// begun, so never inside one; the decoder knows nothing of it and loses nothing.
void SpeechResults::CloseLong() {
    if (_words.size() < 2 || _words.back().begin - _words.front().begin < kLongMs) return;
    size_t count = 0;
    for (size_t i = 1; i < _words.size(); ++i) {
        if (_words[i].begin - _words.front().begin >= kLongMs && _words[i].begin - _words[i - 1].end >= kLongGapMs) count = i;
    }
    if (count == 0 && _words.back().begin - _words.front().begin >= kLongestMs) count = _words.size() - 1;
    if (count == 0) return;
    Final(count, false);
    _closed += count;
    Show();
}

void SpeechResults::Flush() { Final(_words.size(), true); }

// The first `count` open words, final; a full stop after them at a pause only.
void SpeechResults::Final(size_t count, bool pause) {
    if (count == 0) return;
    if (pause) _words[count - 1].text += '.';
    const double voiced = _loud.Voiced();
    std::string text, list;
    for (size_t i = 0; i < count; ++i) {
        const Word& word = _words[i];
        if (i > 0) {
            text += ' ';
            list += ',';
        }
        text += word.text;
        const long long t0 = Start(word.begin, word.end, voiced);
        const long long t1 = std::max(t0, i + 1 == count ? End(word.begin, word.end, voiced) : OnClock(word.end));
        list += "{\"w\":" + Quoted(word.text) + ",\"t0\":" + std::to_string(t0) + ",\"t1\":" + std::to_string(t1) + "}";
    }
    _words.erase(_words.begin(), _words.begin() + static_cast<std::ptrdiff_t>(count));
    _shown.clear();
    _send("{\"kind\":\"final\",\"seq\":" + std::to_string(_seq++) + ",\"text\":" + Quoted(text) + ",\"words\":[" + list + "]}");
}

// A word's start on the session's clock: its first voiced frame, so a word
// guessed into the quiet before it starts with the voice; as guessed when it has none.
long long SpeechResults::Start(double begin, double end, double voiced) const {
    size_t frame = static_cast<size_t>(begin / kFrameMs);
    // A first word after a long silence: its sound is let go.
    if (!_loud.Kept(frame)) return OnClock(begin);
    const size_t last = std::min(static_cast<size_t>(end / kFrameMs), _loud.Frames() - 1);
    const size_t from = frame;
    while (frame < last && _loud.At(frame) < voiced) ++frame;
    const bool none = frame == last && _loud.At(last) < voiced;
    return OnClock(frame == from || none ? begin : static_cast<double>(frame) * kFrameMs);
}

// A last word's end: after its last voiced frame; as guessed when it has none.
long long SpeechResults::End(double begin, double end, double voiced) const {
    const size_t first = static_cast<size_t>(begin / kFrameMs);
    if (!_loud.Kept(first)) return OnClock(end);
    size_t after = std::min(static_cast<size_t>(end / kFrameMs), _loud.Frames());
    while (after > first && _loud.At(after - 1) < voiced) --after;
    return OnClock(after > first ? static_cast<double>(after) * kFrameMs : end);
}

// Ms of audio on the session's clock.
long long SpeechResults::OnClock(double ms) const {
    double offset = 0;
    for (const auto& [from, ahead] : _offsets) {
        if (from <= ms) offset = ahead;
    }
    return std::llround(ms + offset);
}

} // namespace magerie
