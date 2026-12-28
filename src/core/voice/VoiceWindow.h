#pragma once

// Voice Notes over another app's window (docs/design/voice-notes-any-app.md,
// section 12): the one window the person picks in the system's own picker,
// the talk key, the pill, and the window's video while the person talks.
// Off until On: no key, no picker, no panel. The platform's: the Mac's is
// platform/apple/macos/AppleVoiceWindow.mm; elsewhere the null one, which
// says why it cannot run.
//
// The guards hold here: frames only from the window picked (never the
// screen); never moving, focusing or opening another app's window; never
// touching the system's sound.
//
// Events are JSON objects, on the main thread through MainThreadQueue, never
// inside a call:
//   {"kind":"picked","app","bundle","title","pid","x","y","width","height"}  a window was picked ("kept": it was before, for another Magerie window)
//   {"kind":"window","title","x","y","width","height"}  it moved, or its title changed
//   {"kind":"unpicked","why"}        the pick ended (cancelled, the window closed)
//   {"kind":"talk","down":true}      the talk key went down (false: up)
//   {"kind":"pointer","u","v"}       about 20 a second while recording, over the window
//   {"kind":"pill","action":"send"|"cancel"|"allow"|"deny"}   a press on the pill
//   {"kind":"videoStarted"}          the video's first frame: the note's clock for it
//   {"kind":"video","ok","path","error"}     the video is written (after StopVideo)
//   {"kind":"still","id","ok","path","error"}   a still is written
//   {"kind":"taken"}                 another Magerie window has it now: no event comes after this one
//   {"kind":"error","message"}       what went wrong, in words for the pill
// The window's size is in points; u, v run 0 to 1 from its top left.

#include <functional>
#include <memory>
#include <string>

namespace magerie {

class IVoiceWindow {
public:
    using Events = std::function<void(const std::string& json)>;
    virtual ~IVoiceWindow() = default;

    // "" when it can run here, else why not, in words for the person.
    virtual std::string Availability() = 0;
    // On: the talk key is the system's. Events go to `events` until Off, or
    // until another On takes it over with the window picked ("taken"). False
    // when it cannot run.
    virtual bool On(Events events) = 0;
    // Off: the key, the pill and the pick all go.
    virtual void Off() = 0;
    // The system's picker, for a window or another one.
    virtual void Pick() = 0;
    // The picked window let go, quietly (no "unpicked" event): the person
    // said Forget. Nothing picked is fine.
    virtual void Unpick() = 0;
    // The window's video from now, to `path` (.mp4), at about `fps`, small;
    // the pointer samples come while it runs. False with no window picked.
    virtual bool StartVideo(const std::string& path, int fps) = 0;
    // The video ends; a "video" event says where it went.
    virtual void StopVideo() = 0;
    // A still of the window now to `path` (PNG); a "still" event with `id`.
    virtual bool Still(const std::string& path, int id) = 0;
    // What the pill shows: {"text","asking","talking","hidden"} (asking:
    // Allow and No; talking: Send and Cancel; hidden: no pill).
    virtual void Pill(const std::string& json) = 0;
    // The frame of `video` at `seconds` to `png`. "" when written, else why not.
    virtual std::string FrameAt(const std::string& video, double seconds, const std::string& png) = 0;
    // A dev build's door for an agent: the person's acts fed as if made
    // ({"kind":"talk","down"}, {"kind":"pill","action"}), each going the path
    // a real one goes; {"kind":"pickWindow","id"} picks without the picker.
    virtual void Feed(const std::string& json) = 0;
};

// The process's (PlatformServices::voiceWindow); the one way to it.
IVoiceWindow& GetVoiceWindow();

// One that never runs: Availability() says `why`.
std::unique_ptr<IVoiceWindow> MakeNullVoiceWindow(std::string why);

} // namespace magerie
