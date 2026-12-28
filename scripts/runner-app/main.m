// MagerieRunner: runs one normal-prio.sh script with no window (macOS). scripts/runner-app/README.md.
//
//   open -g -n -a MagerieRunner.app --args <script>
//
// An agent app (LSUIElement: no Dock icon, no menu bar, no window), so LaunchServices starts it as
// its own app: the app band (a child of a background agent session sits at pri 4; under the runner
// at pri 31), and the runner is the responsible app that the muted audio tap asks for audio capture,
// with its own grant, the way a Terminal window is. It holds an activity for the run (App Nap would
// drop a hidden app to pri 4 about a minute in), runs the script with bash, its stdin, stdout and
// stderr on /dev/null (the script tees its own output and writes its own status file), and exits
// with the script's status. Launched by LaunchServices, it first checks in as an app (below).
#import <AppKit/AppKit.h>
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;

int main(int argc, char **argv) {
    @autoreleasepool {
        const char *script = NULL;
        for (int i = 1; i < argc; i++) {
            if (strncmp(argv[i], "-psn_", 5) != 0) { script = argv[i]; break; }
        }
        if (!script) return 2;
        // LaunchServices told appleeventsd this pid was launching (its launch hint). An app answers it
        // by checking in on its first event; without that, appleeventsd keeps the hint until it
        // restarts and refuses the next app launched with this pid its first Apple event, so a
        // document opened that way never reaches it (#1036, #1022). Only a LaunchServices launch
        // (parent launchd) has a hint; a direct run (the npidle gate) stays off the window server.
        if (getppid() == 1) {
            [[NSApplication sharedApplication] finishLaunching];
            (void)[NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate dateWithTimeIntervalSinceNow:0.2]
                                        inMode:NSDefaultRunLoopMode dequeue:YES];
        }
        id activity = [[NSProcessInfo processInfo] beginActivityWithOptions:(NSActivityUserInitiated | NSActivityLatencyCritical)
                                                                    reason:@"normal-prio.sh run"];
        posix_spawn_file_actions_t fa;
        posix_spawn_file_actions_init(&fa);
        posix_spawn_file_actions_addopen(&fa, 0, "/dev/null", O_RDONLY, 0);
        posix_spawn_file_actions_addopen(&fa, 1, "/dev/null", O_WRONLY, 0);
        posix_spawn_file_actions_addopen(&fa, 2, "/dev/null", O_WRONLY, 0);
        char *args[] = { "/bin/bash", (char *)script, NULL };
        pid_t pid;
        int spawned = posix_spawn(&pid, "/bin/bash", &fa, NULL, args, environ);
        posix_spawn_file_actions_destroy(&fa);
        if (spawned != 0) return 98;
        int st = 0;
        while (waitpid(pid, &st, 0) < 0 && errno == EINTR) {}
        [[NSProcessInfo processInfo] endActivity:activity];
        return WIFEXITED(st) ? WEXITSTATUS(st) : 128 + WTERMSIG(st);
    }
}
