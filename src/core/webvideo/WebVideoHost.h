// WebVideoHost - the App's live players and the elements they follow.
// Every Webpage node with a video link has an entry; at most kMaxLive of
// them hold a live web view (each is a web process of about 110 MB:
// docs/proposals/webpage-video.md section 9). Each frame, after layout, it
// places every entry on its anchor element's window rect, clipped by the
// anchor's clipping ancestors. An entry that can't show (anchor gone, out
// of view, under 200 x 200, covered by an element painted above it,
// hidden) hides its view, and after kUnloadMs
// hidden its view unloads; an entry that can show loads one when a place is
// free. Where no view shows, the node's own card is what the person sees.
#pragma once

#include "Types.h"
#include "webvideo/WebVideoPlayer.h"

#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace magerie {

class Element;

class WebVideoHost {
public:
    /** Finds a mounted element by testID (the JS runtime's map). */
    using ElementLookup = std::function<std::shared_ptr<Element>(const std::string& testId)>;
    using RootGetter = std::function<std::shared_ptr<Element>()>;
    static constexpr int kMaxLive = 6;
    /** YouTube's minimum player viewport. */
    static constexpr float kMinSide = 200.0f;
    static constexpr double kUnloadMs = 10000.0;

    explicit WebVideoHost(std::unique_ptr<IWebVideoPlayer> player);
    ~WebVideoHost();

    int MaxLive() const { return _player ? kMaxLive : 0; }

    /** Add a player over the element with `anchorTestId`. 0 = refused: no
     *  player service, an empty page, or no such element. Past kMaxLive it
     *  is accepted and waits, unloaded, for a place. `ownerTestId` (the
     *  node's root) marks what may lie over the player without covering it:
     *  the node's own handles and ring. Empty: the anchor alone.
     *  `frameStyle`: CSS for the player's own frame, kept across reloads. */
    int Open(const std::string& anchorTestId, const std::string& html, const std::string& baseUrl,
             const std::string& ownerTestId = "", const std::string& frameStyle = "");
    void SetShown(int id, bool shown);
    void Pause(int id);
    void Close(int id);
    void CloseAll();

    void SetLookup(ElementLookup lookup) { _lookup = std::move(lookup); }
    /** The window's root element, for the cover test (App sets it). */
    void SetRootGetter(RootGetter root) { _root = std::move(root); }
    void SetEventSink(IWebVideoPlayer::EventSink sink);

    /** Once per frame, after layout. */
    void Follow();
    /** Test-only: from the first call the host's clock is virtual and moves
     *  only by these steps (magerie.advanceTime). */
    void AdvanceClockForTests(double ms);
    /** Test-only: microseconds per Follow, the mean over `runs`. */
    double FollowCostUsForTests(int runs);

    struct Placed {
        int id = 0;
        std::string anchorTestId;
        Rect rect;
        bool shown = false;
        bool loaded = false;
        int resumes = 0;
        int clicks = 0;
        float passthroughBottom = 0;
    };
    /** Test-only: every entry and where Follow last put it. */
    std::vector<Placed> LiveForTests() const;
    /** The player's control strip (points from its bottom) takes presses
     *  itself; elsewhere the board does. 0: the board takes all. */
    void SetPassthroughBottom(int id, float points);
    /** A click on player `id` at (x, y) in its anchor's layout units, sent
     *  in as the person's. False: no shown player. */
    bool Click(int id, float x, float y, int clickCount);
    /** Test-only: whether a player takes a press at window point (x, y). */
    bool TakesPressAtForTests(float x, float y) const;
    /** Test-only: deliver `event` as if player `id`'s page posted it. */
    void EventForTests(int id, const WebVideoEvent& event);

private:
    struct Entry {
        std::string anchorTestId;
        std::string html;
        std::string baseUrl;
        std::string ownerTestId;
        std::string frameStyle;
        std::weak_ptr<Element> anchor;
        std::weak_ptr<Element> owner;
        bool wantShown = true;
        Rect rect;
        bool shown = false;
        /** The platform view's id, 0 while unloaded. */
        int viewId = 0;
        /** When it last went from shown to hidden (ms), -1 while shown. */
        double hiddenSince = -1;
        /** Playing, as its last event said. */
        bool playing = false;
        /** Paused by cover while playing: plays again when uncovered. */
        bool resumeOnShow = false;
        int resumes = 0;
        int clicks = 0;
        float passthroughBottom = 0;
    };
    std::shared_ptr<Element> Anchor(Entry& e);
    bool Covered(Entry& e, Element* anchor, const Rect& clip);
    void OnEvent(int id, Entry& entry, const WebVideoEvent& event);
    double Now() const;
    int LoadedCount() const;

    std::unique_ptr<IWebVideoPlayer> _player;
    ElementLookup _lookup;
    RootGetter _root;
    IWebVideoPlayer::EventSink _sink;
    std::map<int, Entry> _entries;
    int _nextId = 0;
    double _testClockMs = -1;
};

} // namespace magerie
