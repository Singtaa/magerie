#pragma once

namespace magerie {

// No console or pipe write on the UI thread (#914). A console can stop
// taking writes (a QuickEdit selection, Pause), and so can a pipe whose
// reader stalls; the next printf / fprintf(stderr) / std::cout then blocks
// whichever thread made it, the UI thread included, for as long as the stall
// lasts.
//
// RouteStdioThroughDrains points each of stdout and stderr that reaches a
// pipe (or, with claimConsole, the attached console in place of no
// destination at all) at a pipe of our own: its CRT descriptor and its Win32
// standard handle both, since some code writes through GetStdHandle. A reader thread empties that pipe
// into a bounded queue (1 MB) that drops what does not fit and counts it; a
// writer thread forwards the queue to the real destination, then says what
// was dropped ("[stdio] dropped N bytes ..."). A file stays as it is: a disk
// write does not stall. Text reaching a console is converted from UTF-8 and
// written with WriteConsoleW, so it shows whatever the console's code page.
//
// At exit the queues get a bounded flush (half a second); a destination still
// stalled then loses its tail. Call once, early in WinMain, after
// AttachConsole when claimConsole is set.
void RouteStdioThroughDrains(bool claimConsole);

} // namespace magerie
