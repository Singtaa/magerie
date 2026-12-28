// Keep the app under test silent, and record it on request (macOS). Used by
// ./test.sh (every test binary it starts) and the golden path (every app it
// launches; step 1b's recording). The Windows twin is inside the app: under
// --test and in the golden path its video engine plays at a -160 dB stream
// volume (MAGERIE_MUTE_OUTPUT), and the golden path records it with
// record-output-audio.ps1 (process loopback) and reads the engine's own
// output tap (MAGERIE_AUDIO_TAP).
//
//   clang -fobjc-arc -O2 -framework Foundation -framework CoreAudio \
//       scripts/app-audio-tap.m -o app-audio-tap
//   app-audio-tap [--descendants-of <pid>] [--log <file>]
//
// Every process that plays audio and descends from --descendants-of (test.sh
// passes its own pid, which covers each shard and any timeout wrapper), or
// that is named by an "add <pid>" line on stdin (the golden path's app, which
// `open` starts outside its tree), gets a Core Audio process tap (macOS 14.2+)
// made CATapMuted: none of its audio reaches the speakers or headphones,
// while the tap still reads it. Nothing else on the machine is touched.
//
// A process is known to Core Audio only once it first touches audio; the
// tool listens for that and taps it at once (about 40 ms), so an app that
// opens audio and plays in the same instant can leak those first
// milliseconds (measured: it never did, see pre/post below). Each tap is read
// through a private aggregate device that holds the tap and NO hardware
// device, so a recording is at the tap's own rate (48 kHz) whatever the
// person's output device does: with the device as the aggregate's clock, a
// recording took the rate the device had when the app first played, and a
// headset that switched modes since (a Bluetooth headset drops to 16 kHz
// when an app opens its microphone) mislabelled every sample. A run also
// never opens, clocks or reconfigures the device the person listens on.
//
// stdin, one command a line:
//   add <pid>                          tap this process too (now or once it
//                                      plays)
//   record <pid> <out.bin> <seconds>   record it; prints "recording <pid>" at
//                                      once, "recorded <rate> <channels>
//                                      <epoch ms> <position> <latency ms>
//                                      <start latency ms> <changes>
//                                      <start uid> <end uid>" when done (or
//                                      "error record: ..."): the first
//                                      packet's wall time and device
//                                      position, and the default output's
//                                      latency at the end (what the app
//                                      hands the device is heard that long
//                                      after the tap reads it; #904); then
//                                      the default output as the recording
//                                      started, how often the default output
//                                      changed to another device while it
//                                      ran, and the UIDs at its start and end
//                                      (percent-encoded, "-" when unread). A
//                                      recording across a change cannot be
//                                      timed against one latency (#1140: a
//                                      Bluetooth headset that disconnected
//                                      mid-recording read its plays 134 ms
//                                      early against the speakers' latency).
//                                      The route is only read, never set.
//   running <pid>                      prints "running <pid> <0|1>": whether
//                                      the process runs an output now
//   route                              prints "route <uid> <latency ms>
//                                      <changes>": the default output now and
//                                      how often it changed since the tool
//                                      started (the record line's fields)
// The recording has record-output-audio.ps1's packet format: each packet an
// int64 device position (frames), int32 frame count, int32 flags (0), then
// that many float32 mono samples (the channels averaged). A tap delivers
// silence as zeros and a reader places packets by position, so frames the
// device skipped (an overload) read as silence too.
//
// stdout also says "muted <pid> pre=<0|1> post=<0|1>" per tapped process and
// "error <pid> <what> <status>" when a tap could not be made (that process
// plays aloud). pre and post are kAudioProcessPropertyIsRunningOutput just
// before the tap is made and once it runs: pre=1 means the process was
// already playing before its tap existed, so that sound could be heard (a
// process added while it plays reads 1, one tapped as it first touches audio
// reads 0). --log appends "tap <pid> <epoch ms> pre=.. post=.." per tap, and
// "<pid> <epoch ms> <peak>" for every IO cycle with sound, written when the
// process goes: what played, when, for an inventory. It exits when
// the --descendants-of process is gone (without one, when its parent is), or
// on SIGTERM / SIGINT.
//
// It needs "System Audio Recording" for the app that launched it (Terminal,
// the IDE); until that is granted macOS holds the first tap's start on a
// consent prompt and the app under test plays aloud.
#import <CoreAudio/CoreAudio.h>
#import <CoreAudio/CATapDescription.h>
#import <CoreAudio/AudioHardwareTapping.h>
#import <Foundation/Foundation.h>
#include <errno.h>
#include <libproc.h>
#include <mach/mach_time.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>

typedef struct { int64_t pos; int32_t n; size_t off; } Packet;
typedef struct { uint64_t host; float peak; } Level;

typedef struct {
    pid_t pid;
    AudioObjectID proc, tap, agg;
    AudioDeviceIOProcID io;
    Float64 rate;
    _Atomic UInt32 channels;
    // A recording: the IO block appends while `capOn`; `busy` brackets each
    // append so the main thread can take the buffers back safely.
    _Atomic int capOn, busy;
    float* cap; size_t capCap, capN;
    Packet* pk; size_t pkCap, pkN;
    uint64_t firstHost;   // the recording's first packet, host time
    // The default output as the recording started (#1140).
    char startUID[256];
    double startLatencyMs;
    unsigned startChanges;
    // --log: one entry per IO cycle with sound.
    Level* lv; size_t lvCap; _Atomic size_t lvN;
} Tap;

static pid_t gRoot = 0;
static FILE* gLog = NULL;
static NSMutableDictionary<NSNumber*, NSValue*>* gTaps;   // process object -> Tap*
static NSMutableSet<NSNumber*>* gAdded;                    // pids from "add"
static NSMutableSet<NSNumber*>* gPassed;                   // process objects not ours (until the next add)
static NSMutableDictionary<NSNumber*, NSArray*>* gPending; // pid -> @[file, deadline] of a record waiting for its tap
static NSString* gRouteUID = @"-";                         // the default output now (main queue)
static unsigned gRouteChanges = 0;                         // times it became another device (main queue)

static AudioObjectPropertyAddress Global(AudioObjectPropertySelector sel) {
    return (AudioObjectPropertyAddress){ sel, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
}

// Whether the process has an active output stream now (0 when unknown).
static UInt32 RunningOutput(AudioObjectID proc) {
    UInt32 running = 0, size = sizeof(running);
    AudioObjectPropertyAddress a = Global(kAudioProcessPropertyIsRunningOutput);
    AudioObjectGetPropertyData(proc, &a, 0, NULL, &size, &running);
    return running;
}

static AudioDeviceID DefaultOutput(void) {
    AudioObjectPropertyAddress d = Global(kAudioHardwarePropertyDefaultOutputDevice);
    AudioDeviceID dev = 0;
    UInt32 size = sizeof(dev);
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &d, 0, NULL, &size, &dev)) return 0;
    return dev;
}

// The default output's UID as one token: percent-encoded, "-" when unread.
static NSString* OutputUID(void) {
    const AudioDeviceID dev = DefaultOutput();
    if (!dev) return @"-";
    CFStringRef uid = NULL;
    UInt32 size = sizeof(uid);
    AudioObjectPropertyAddress a = Global(kAudioDevicePropertyDeviceUID);
    if (AudioObjectGetPropertyData(dev, &a, 0, NULL, &size, &uid) || !uid) return @"-";
    NSString* s = (__bridge_transfer NSString*)uid;
    NSString* token = [s stringByAddingPercentEncodingWithAllowedCharacters:NSCharacterSet.URLPathAllowedCharacterSet];
    return token.length ? token : @"-";
}

// The default output's whole latency (device, safety offset, buffer and
// stream), as the app reads it for a start (StartLeadSec); 0 when unread.
static double OutputLatencyMs(void) {
    const AudioDeviceID dev = DefaultOutput();
    if (!dev) return 0;
    UInt32 size;
    Float64 rate = 0;
    AudioObjectPropertyAddress r = Global(kAudioDevicePropertyNominalSampleRate);
    size = sizeof(rate);
    if (AudioObjectGetPropertyData(dev, &r, 0, NULL, &size, &rate) || rate <= 0) return 0;
    UInt32 frames = 0;
    const AudioObjectPropertySelector sels[] = { kAudioDevicePropertyLatency, kAudioDevicePropertySafetyOffset, kAudioDevicePropertyBufferFrameSize };
    for (int i = 0; i < 3; i++) {
        AudioObjectPropertyAddress a = { sels[i], kAudioObjectPropertyScopeOutput, kAudioObjectPropertyElementMain };
        UInt32 v = 0;
        size = sizeof(v);
        if (!AudioObjectGetPropertyData(dev, &a, 0, NULL, &size, &v)) frames += v;
    }
    AudioObjectPropertyAddress sa = { kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput, kAudioObjectPropertyElementMain };
    AudioStreamID streams[8];
    size = sizeof(streams);
    if (!AudioObjectGetPropertyData(dev, &sa, 0, NULL, &size, streams) && size >= sizeof(AudioStreamID)) {
        AudioObjectPropertyAddress la = Global(kAudioStreamPropertyLatency);
        UInt32 v = 0;
        size = sizeof(v);
        if (!AudioObjectGetPropertyData(streams[0], &la, 0, NULL, &size, &v)) frames += v;
    }
    return frames / rate * 1000;
}

static void Say(NSString* line) {
    printf("%s\n", line.UTF8String);
    fflush(stdout);
}

static bool Alive(pid_t p) { return kill(p, 0) == 0 || errno != ESRCH; }

static bool DescendsFrom(pid_t p, pid_t root) {
    for (int hops = 0; p > 1 && hops < 64; hops++) {
        if (p == root) return true;
        struct proc_bsdinfo info;
        if (proc_pidinfo(p, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info)) return false;
        p = (pid_t)info.pbi_ppid;
    }
    return false;
}

static double EpochMs(uint64_t host) {
    static mach_timebase_info_data_t tb;
    if (!tb.denom) mach_timebase_info(&tb);
    const double ageMs = ((double)mach_absolute_time() - (double)host) * tb.numer / tb.denom / 1e6;
    return [[NSDate date] timeIntervalSince1970] * 1000 - ageMs;
}

static Tap* TapForPid(pid_t pid) {
    for (NSValue* v in gTaps.allValues) {
        Tap* t = v.pointerValue;
        if (t->pid == pid) return t;
    }
    return NULL;
}

// Take a running recording back from the IO block, write it, say so.
static void FinishRecord(Tap* t, NSString* file) {
    atomic_store(&t->capOn, 0);
    while (atomic_load(&t->busy)) { }
    FILE* f = fopen(file.fileSystemRepresentation, "wb");
    if (!f) { Say([NSString stringWithFormat:@"error record: cannot write %@", file]); return; }
    for (size_t p = 0; p < t->pkN; p++) {
        const int32_t flags = 0;
        fwrite(&t->pk[p].pos, 8, 1, f);
        fwrite(&t->pk[p].n, 4, 1, f);
        fwrite(&flags, 4, 1, f);
        fwrite(t->cap + t->pk[p].off, 4, t->pk[p].n, f);
    }
    fclose(f);
    const bool full = t->capN >= t->capCap || t->pkN >= t->pkCap;
    const double firstMs = t->pkN ? EpochMs(t->firstHost) : 0;
    const long long firstPos = t->pkN ? (long long)t->pk[0].pos : 0;
    free(t->cap); free(t->pk);
    t->cap = NULL; t->pk = NULL;
    if (full) Say(@"error record: the recording overflowed its buffer");
    else Say([NSString stringWithFormat:@"recorded %d %u %.1f %lld %.1f %.1f %u %s %@", (int)t->rate, (unsigned)atomic_load(&t->channels),
                                        firstMs, firstPos, OutputLatencyMs(), t->startLatencyMs,
                                        gRouteChanges - t->startChanges, t->startUID, OutputUID()]);
}

static void StartRecord(Tap* t, NSString* file, NSDate* deadline) {
    if (t->cap) { Say(@"error record: already recording"); return; }
    const double secs = MAX(0, deadline.timeIntervalSinceNow);
    t->capCap = (size_t)(t->rate * (secs + 2));
    t->pkCap = 1 << 16;
    t->cap = calloc(t->capCap, sizeof(float));
    t->pk = calloc(t->pkCap, sizeof(Packet));
    t->capN = t->pkN = 0;
    // Read now: a change the listener has not heard yet happened before the
    // recording, so it is counted here, not as one during it.
    NSString* uid = OutputUID();
    if (![uid isEqualToString:gRouteUID]) { gRouteUID = uid; gRouteChanges++; }
    strlcpy(t->startUID, uid.UTF8String, sizeof(t->startUID));
    t->startLatencyMs = OutputLatencyMs();
    t->startChanges = gRouteChanges;
    atomic_store(&t->capOn, 1);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(secs * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        FinishRecord(t, file);
    });
}

static void WriteLevels(Tap* t) {
    if (!gLog) return;
    const size_t n = atomic_load(&t->lvN);
    for (size_t i = 0; i < n; i++) fprintf(gLog, "%d %.0f %.4f\n", (int)t->pid, EpochMs(t->lv[i].host), t->lv[i].peak);
    fflush(gLog);
    atomic_store(&t->lvN, 0);
}

static void Untap(NSNumber* key) {
    Tap* t = gTaps[key].pointerValue;
    [gTaps removeObjectForKey:key];
    if (t->io) { AudioDeviceStop(t->agg, t->io); AudioDeviceDestroyIOProcID(t->agg, t->io); }
    if (t->agg) AudioHardwareDestroyAggregateDevice(t->agg);
    if (t->tap) AudioHardwareDestroyProcessTap(t->tap);
    atomic_store(&t->capOn, 0);
    WriteLevels(t);
    free(t->cap); free(t->pk); free(t->lv);
    free(t);
}

static void Quit(int code) {
    for (NSNumber* key in gTaps.allKeys) Untap(key);
    if (gLog) fclose(gLog);
    exit(code);
}

static void TapProcess(AudioObjectID proc, pid_t pid) {
    Tap* t = calloc(1, sizeof(Tap));
    t->pid = pid;
    t->proc = proc;
    gTaps[@(proc)] = [NSValue valueWithPointer:t];
    OSStatus err = noErr;
    NSString* what = nil;
    UInt32 pre = 0, post = 0;
    do {
        CATapDescription* desc = [[CATapDescription alloc] initStereoMixdownOfProcesses:@[ @(proc) ]];
        desc.privateTap = YES;
        // Muted: none of the process's audio goes to the hardware while the
        // tap exists (CATapMutedWhenTapped would play it until the first read).
        desc.muteBehavior = CATapMuted;
        // The window: output already running before the tap exists could
        // have been heard. Read just before the tap is made.
        pre = RunningOutput(proc);
        if ((err = AudioHardwareCreateProcessTap(desc, &t->tap))) { what = @"tap"; break; }

        NSDictionary* agg = @{
            @kAudioAggregateDeviceNameKey: @"Magerie test audio tap",
            @kAudioAggregateDeviceUIDKey: [NSUUID UUID].UUIDString,
            @kAudioAggregateDeviceIsPrivateKey: @YES,
            @kAudioAggregateDeviceIsStackedKey: @NO,
            @kAudioAggregateDeviceTapAutoStartKey: @YES,
            @kAudioAggregateDeviceSubDeviceListKey: @[],   // the tap alone: no hardware device
            @kAudioAggregateDeviceTapListKey: @[ @{ @kAudioSubTapDriftCompensationKey: @YES,
                                                   @kAudioSubTapUIDKey: desc.UUID.UUIDString } ],
        };
        if ((err = AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)agg, &t->agg))) { what = @"aggregate"; break; }
        UInt32 size = sizeof(t->rate);
        AudioObjectPropertyAddress addr = Global(kAudioDevicePropertyNominalSampleRate);
        if ((err = AudioObjectGetPropertyData(t->agg, &addr, 0, NULL, &size, &t->rate))) { what = @"rate"; break; }

        if (gLog) { t->lvCap = 1 << 20; t->lv = calloc(t->lvCap, sizeof(Level)); }
        err = AudioDeviceCreateIOProcIDWithBlock(&t->io, t->agg, NULL,
            ^(const AudioTimeStamp* now, const AudioBufferList* in, const AudioTimeStamp* inTime,
              AudioBufferList* out, const AudioTimeStamp* outTime) {
                if (!in || in->mNumberBuffers == 0) return;
                const AudioBuffer* b0 = &in->mBuffers[0];
                // Interleaved: one buffer of ch channels. Non-interleaved: ch buffers of one.
                const bool inter = in->mNumberBuffers == 1;
                const UInt32 ch = inter ? (b0->mNumberChannels ?: 1) : in->mNumberBuffers;
                const UInt32 frames = inter ? b0->mDataByteSize / (4 * ch) : b0->mDataByteSize / 4;
                atomic_store(&t->channels, ch);
                atomic_store(&t->busy, 1);
                const bool rec = atomic_load(&t->capOn) && t->pkN < t->pkCap && t->capN + frames <= t->capCap;
                if (rec && t->pkN == 0) t->firstHost = inTime->mHostTime;
                if (rec) t->pk[t->pkN++] = (Packet){ (int64_t)inTime->mSampleTime, (int32_t)frames, t->capN };
                float peak = 0;
                for (UInt32 i = 0; i < frames; i++) {
                    float s = 0;
                    for (UInt32 k = 0; k < ch; k++)
                        s += inter ? ((const float*)b0->mData)[i * ch + k] : ((const float*)in->mBuffers[k].mData)[i];
                    s /= ch;
                    if (rec) t->cap[t->capN + i] = s;
                    peak = fmaxf(peak, fabsf(s));
                }
                if (rec) t->capN += frames;
                atomic_store(&t->busy, 0);
                const size_t n = atomic_load(&t->lvN);
                if (t->lv && peak > 1e-4f && n < t->lvCap) { t->lv[n] = (Level){ inTime->mHostTime, peak }; atomic_store(&t->lvN, n + 1); }
            });
        if (err) { what = @"ioproc"; break; }
        if ((err = AudioDeviceStart(t->agg, t->io))) { what = @"start"; break; }
        post = RunningOutput(proc);
    } while (0);
    if (what) {
        Say([NSString stringWithFormat:@"error %d %@ %d", (int)pid, what, (int)err]);
        Untap(@(proc));
        return;
    }
    Say([NSString stringWithFormat:@"muted %d pre=%u post=%u", (int)pid, (unsigned)pre, (unsigned)post]);
    if (gLog) {
        fprintf(gLog, "tap %d %.0f pre=%u post=%u\n", (int)pid, [[NSDate date] timeIntervalSince1970] * 1000, (unsigned)pre, (unsigned)post);
        fflush(gLog);
    }
    NSArray* pending = gPending[@(pid)];
    if (pending) {
        [gPending removeObjectForKey:@(pid)];
        StartRecord(t, pending[0], pending[1]);
    }
}

// Tap every process Core Audio knows that is ours and not tapped yet.
static void Scan(void) {
    AudioObjectPropertyAddress pl = Global(kAudioHardwarePropertyProcessObjectList);
    UInt32 bytes = 0;
    if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &pl, 0, NULL, &bytes)) return;
    AudioObjectID* ids = malloc(bytes ?: 1);
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &pl, 0, NULL, &bytes, ids)) { free(ids); return; }
    for (UInt32 i = 0; i < bytes / sizeof(AudioObjectID); i++) {
        NSNumber* key = @(ids[i]);
        if (gTaps[key] || [gPassed containsObject:key]) continue;
        pid_t pid = 0;
        UInt32 sz = sizeof(pid);
        AudioObjectPropertyAddress pa = Global(kAudioProcessPropertyPID);
        if (AudioObjectGetPropertyData(ids[i], &pa, 0, NULL, &sz, &pid)) continue;
        const bool ours = pid != getpid() && ([gAdded containsObject:@(pid)] || (gRoot > 0 && DescendsFrom(pid, gRoot)));
        if (ours) TapProcess(ids[i], pid);
        else [gPassed addObject:key];
    }
    free(ids);
}

static void Command(NSString* line) {
    NSArray<NSString*>* w = [line componentsSeparatedByCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
    w = [w filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"length > 0"]];
    if (w.count == 2 && [w[0] isEqualToString:@"add"]) {
        [gAdded addObject:@(w[1].intValue)];
        [gPassed removeAllObjects];
        Scan();
    } else if (w.count == 4 && [w[0] isEqualToString:@"record"]) {
        const pid_t pid = w[1].intValue;
        NSDate* deadline = [NSDate dateWithTimeIntervalSinceNow:w[3].doubleValue];
        Say([NSString stringWithFormat:@"recording %d", (int)pid]);
        Tap* t = TapForPid(pid);
        if (t) StartRecord(t, w[2], deadline);
        else {
            // Not playing yet: start once it is tapped; give up at the deadline.
            gPending[@(pid)] = @[ w[2], deadline ];
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(w[3].doubleValue * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
                if (!gPending[@(pid)]) return;
                [gPending removeObjectForKey:@(pid)];
                Say([NSString stringWithFormat:@"error record: process %d never played audio", (int)pid]);
            });
        }
    } else if (w.count == 2 && [w[0] isEqualToString:@"running"]) {
        pid_t pid = w[1].intValue;
        AudioObjectID proc = 0;
        UInt32 size = sizeof(proc);
        AudioObjectPropertyAddress tp = Global(kAudioHardwarePropertyTranslatePIDToProcessObject);
        AudioObjectGetPropertyData(kAudioObjectSystemObject, &tp, sizeof(pid), &pid, &size, &proc);
        Say([NSString stringWithFormat:@"running %d %u", (int)pid, proc ? (unsigned)RunningOutput(proc) : 0u]);
    } else if (w.count == 1 && [w[0] isEqualToString:@"route"]) {
        Say([NSString stringWithFormat:@"route %@ %.1f %u", OutputUID(), OutputLatencyMs(), gRouteChanges]);
    } else if (line.length) {
        Say([NSString stringWithFormat:@"error unknown command: %@", line]);
    }
}

int main(int argc, const char* argv[]) {
    @autoreleasepool {
        for (int i = 1; i < argc; i++) {
            if (!strcmp(argv[i], "--descendants-of") && i + 1 < argc) gRoot = (pid_t)atoi(argv[++i]);
            else if (!strcmp(argv[i], "--log") && i + 1 < argc) gLog = fopen(argv[++i], "a");
            else { fprintf(stderr, "usage: app-audio-tap [--descendants-of <pid>] [--log <file>]\n"); return 2; }
        }
        gTaps = [NSMutableDictionary dictionary];
        gAdded = [NSMutableSet set];
        gPassed = [NSMutableSet set];
        gPending = [NSMutableDictionary dictionary];
        const pid_t parent = getppid();

        // A process touching audio for the first time joins this list.
        AudioObjectPropertyAddress pl = Global(kAudioHardwarePropertyProcessObjectList);
        AudioObjectAddPropertyListenerBlock(kAudioObjectSystemObject, &pl, dispatch_get_main_queue(),
            ^(UInt32 n, const AudioObjectPropertyAddress* a) { Scan(); });
        Scan();

        // The default output, followed so a recording can say it changed
        // while it ran (#1140). Read, never set.
        gRouteUID = OutputUID();
        AudioObjectPropertyAddress dout = Global(kAudioHardwarePropertyDefaultOutputDevice);
        AudioObjectAddPropertyListenerBlock(kAudioObjectSystemObject, &dout, dispatch_get_main_queue(),
            ^(UInt32 n, const AudioObjectPropertyAddress* a) {
                NSString* now = OutputUID();
                if ([now isEqualToString:gRouteUID]) return;
                gRouteUID = now;
                gRouteChanges++;
            });

        // Commands on stdin; EOF just ends them (test.sh gives none).
        dispatch_source_t in = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, STDIN_FILENO, 0, dispatch_get_main_queue());
        __block NSMutableString* buf = [NSMutableString string];
        dispatch_source_set_event_handler(in, ^{
            char chunk[4096];
            const ssize_t n = read(STDIN_FILENO, chunk, sizeof(chunk));
            if (n <= 0) { dispatch_source_cancel(in); return; }
            [buf appendString:[[NSString alloc] initWithBytes:chunk length:(NSUInteger)n encoding:NSUTF8StringEncoding] ?: @""];
            NSRange nl;
            while ((nl = [buf rangeOfString:@"\n"]).location != NSNotFound) {
                NSString* line = [buf substringToIndex:nl.location];
                [buf deleteCharactersInRange:NSMakeRange(0, nl.location + 1)];
                Command([line stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet]);
            }
        });
        dispatch_resume(in);

        // Untap processes that are gone; leave when the run is.
        dispatch_source_t tick = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
        dispatch_source_set_timer(tick, DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC, 50 * NSEC_PER_MSEC);
        dispatch_source_set_event_handler(tick, ^{
            for (NSNumber* key in gTaps.allKeys) {
                Tap* t = gTaps[key].pointerValue;
                if (!Alive(t->pid) && !t->cap) Untap(key);
            }
            if (gRoot > 0 ? !Alive(gRoot) : getppid() != parent) Quit(0);
        });
        dispatch_resume(tick);

        const int sigs[] = { SIGTERM, SIGINT };
        for (int i = 0; i < 2; i++) {
            const int sig = sigs[i];
            signal(sig, SIG_IGN);
            dispatch_source_t s = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, (uintptr_t)sig, 0, dispatch_get_main_queue());
            dispatch_source_set_event_handler(s, ^{ Quit(0); });
            dispatch_resume(s);
        }
        dispatch_main();
    }
}
