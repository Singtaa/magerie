# Record what ONE app plays, for the golden path's loop step (Windows). WASAPI
# process loopback on the app's process tree, shared mode, no permission or
# extra device needed. Only that app's sound is in the recording: an endpoint
# loopback also heard every other process on the box, and another run's
# 440 Hz tone there read as sound after a pause, and its beats against ours
# as gaps (the Windows twin of the Mac's app-audio-tap.m process tap).
# The capture is taken after the app's stream volume: an app playing at the
# golden path's -160 dB (MAGERIE_MUTE_OUTPUT) records at that level, and one
# whose session is muted records nothing.
#
#   pwsh -NoProfile -File scripts/record-output-audio.ps1 -Out rec.bin -Seconds 12 -TargetPid 1234
#
# Prints "recording" once the capture runs and "<rate> <channels>" when
# done. The file is a run of packets, each int64 position (frames), int32
# frame count, int32 flags, then that many float32 mono samples (the channels
# averaged). A process-loopback capture has no device position and runs on
# through silence, so packets follow one another; one marked discontinuous
# (the capture fell behind) is placed by its time, and a reader treats every
# frame it has no packet for as silence.
param([Parameter(Mandatory)][string]$Out, [int]$Seconds = 12, [Parameter(Mandatory)][int]$TargetPid)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System; using System.IO; using System.Runtime.InteropServices; using System.Threading;
[ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IGpAudioClient {
    int Initialize(int share, int flags, long dur, long per, IntPtr fmt, IntPtr guid);
    int GetBufferSize(out uint f); int GetStreamLatency(out long l); int GetCurrentPadding(out uint p);
    int IsFormatSupported(int s, IntPtr f, out IntPtr c); int GetMixFormat(out IntPtr f);
    int GetDevicePeriod(out long d, out long m); int Start(); int Stop(); int Reset();
    int SetEventHandle(IntPtr h); int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object o);
}
[ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IGpAudioCaptureClient {
    int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong pos, out ulong qpc);
    int ReleaseBuffer(uint frames); int GetNextPacketSize(out uint frames);
}
[ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IGpActivateOperation { int GetActivateResult(out int hr, [MarshalAs(UnmanagedType.IUnknown)] out object iface); }
[ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IGpActivateHandler { [PreserveSig] int ActivateCompleted(IGpActivateOperation op); }
[ClassInterface(ClassInterfaceType.None)]
class GpActivated : IGpActivateHandler {
    public ManualResetEvent Done = new ManualResetEvent(false);
    public int Hr; public object Client;
    public int ActivateCompleted(IGpActivateOperation op) {
        int hr; object o; op.GetActivateResult(out hr, out o); Hr = hr; Client = o; Done.Set(); return 0;
    }
}
public static class GpOutputRecorder {
    [DllImport("Mmdevapi.dll", ExactSpelling = true)]
    static extern int ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid riid, IntPtr prop,
        IGpActivateHandler done, out IGpActivateOperation op);
    const int SHARED = 0, LOOPBACK = 0x00020000, DISCONTINUITY = 1, SILENT = 2;
    // The activated client lives in the MTA: a PowerShell (STA) thread cannot use it.
    public static string Run(string outPath, int seconds, int pid) {
        string r = null; Exception ex = null;
        var t = new Thread(() => { try { r = Record(outPath, seconds, pid); } catch (Exception e) { ex = e; } });
        t.SetApartmentState(ApartmentState.MTA); t.Start(); t.Join();
        if (ex != null) throw ex;
        return r;
    }
    static string Record(string outPath, int seconds, int pid) {
        // AUDIOCLIENT_ACTIVATION_PARAMS { PROCESS_LOOPBACK, { pid, INCLUDE_TARGET_PROCESS_TREE } }
        IntPtr p = Marshal.AllocHGlobal(12);
        Marshal.WriteInt32(p, 0, 1); Marshal.WriteInt32(p, 4, pid); Marshal.WriteInt32(p, 8, 0);
        // ...in a PROPVARIANT VT_BLOB: cbSize at 8, pBlobData at 16.
        IntPtr pv = Marshal.AllocHGlobal(24);
        for (int i = 0; i < 24; i++) Marshal.WriteByte(pv, i, 0);
        Marshal.WriteInt16(pv, 0, 65); Marshal.WriteInt32(pv, 8, 12); Marshal.WriteIntPtr(pv, 16, p);
        Guid iidAc = typeof(IGpAudioClient).GUID;
        var activated = new GpActivated(); IGpActivateOperation op;
        Marshal.ThrowExceptionForHR(ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref iidAc, pv, activated, out op));
        if (!activated.Done.WaitOne(5000)) throw new Exception("process loopback activation timed out");
        Marshal.ThrowExceptionForHR(activated.Hr);
        var ac = (IGpAudioClient)activated.Client;
        // A process-loopback client has no mix format of its own: ask for 48 kHz float stereo.
        const int rate = 48000, ch = 2;
        IntPtr fmt = Marshal.AllocHGlobal(18);
        Marshal.WriteInt16(fmt, 0, 3); Marshal.WriteInt16(fmt, 2, ch); Marshal.WriteInt32(fmt, 4, rate);
        Marshal.WriteInt32(fmt, 8, rate * ch * 4); Marshal.WriteInt16(fmt, 12, ch * 4); Marshal.WriteInt16(fmt, 14, 32); Marshal.WriteInt16(fmt, 16, 0);
        Marshal.ThrowExceptionForHR(ac.Initialize(SHARED, LOOPBACK, 2000000, 0, fmt, IntPtr.Zero));
        Guid iidCc = typeof(IGpAudioCaptureClient).GUID; object c;
        Marshal.ThrowExceptionForHR(ac.GetService(ref iidCc, out c));
        var cc = (IGpAudioCaptureClient)c;
        bool first = true; ulong next = 0, qpc0 = 0;
        using (var w = new BinaryWriter(File.Create(outPath))) {
            Marshal.ThrowExceptionForHR(ac.Start());
            Console.Out.WriteLine("recording"); Console.Out.Flush();
            var sw = System.Diagnostics.Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < seconds * 1000L) {
                uint n; Marshal.ThrowExceptionForHR(cc.GetNextPacketSize(out n));
                while (n > 0) {
                    IntPtr data; uint frames, flags; ulong pos, qpc;
                    Marshal.ThrowExceptionForHR(cc.GetBuffer(out data, out frames, out flags, out pos, out qpc));
                    // qpc is in 100 ns units.
                    if (first) { qpc0 = qpc; pos = 0; first = false; }
                    else if ((flags & DISCONTINUITY) != 0) pos = Math.Max(next, (qpc - qpc0) * (ulong)rate / 10000000UL);
                    else pos = next;
                    next = pos + frames;
                    w.Write((long)pos); w.Write((int)frames); w.Write((int)flags);
                    bool silent = (flags & SILENT) != 0;
                    for (int i = 0; i < frames; i++) {
                        float s = 0;
                        if (!silent) for (int k = 0; k < ch; k++) s += BitConverter.Int32BitsToSingle(Marshal.ReadInt32(data, (i * ch + k) * 4));
                        w.Write(s / ch);
                    }
                    Marshal.ThrowExceptionForHR(cc.ReleaseBuffer(frames));
                    Marshal.ThrowExceptionForHR(cc.GetNextPacketSize(out n));
                }
                Thread.Sleep(3);
            }
            ac.Stop();
        }
        Marshal.FreeHGlobal(fmt); Marshal.FreeHGlobal(pv); Marshal.FreeHGlobal(p);
        return rate + " " + ch;
    }
}
"@
[GpOutputRecorder]::Run($Out, $Seconds, $TargetPid)
