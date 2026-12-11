// WASAPI loopback через PowerShell + C# (COM): системный звук без виртуальных
// кабелей. Хелпер печатает в stdout сырой PCM s16le mono 22050 — тот же контракт,
// что и у ffmpeg, поэтому `PcmRing` не меняется. Windows-only; на других ОС
// используется ffmpeg с monitor-устройством.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CS = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class MmaWasapiLoopback
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumerator { }

    private enum EDataFlow { eRender = 0, eCapture = 1, eAll = 2 }
    private enum ERole { eConsole = 0, eMultimedia = 1, eCommunications = 2 }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(EDataFlow dataFlow, int stateMask, out IntPtr devices);
        int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice endpoint);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        int Activate(ref Guid iid, int state, IntPtr activationParams,
            [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioClient
    {
        int Initialize(int shareMode, int flags, long bufferDuration, long periodicity,
            IntPtr format, IntPtr audioSessionGuid);
        int GetBufferSize(out uint frames);
        int GetStreamLatency(out long latency);
        int GetCurrentPadding(out uint padding);
        int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
        int GetMixFormat(out IntPtr format);
        int GetDevicePeriod(out long defaultPeriod, out long minPeriod);
        int Start();
        int Stop();
        int Reset();
        int SetEventHandle(IntPtr handle);
        int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioCaptureClient
    {
        int GetBuffer(out IntPtr data, out uint frames, out int flags, out long devicePosition, out long qpcPosition);
        int ReleaseBuffer(uint frames);
        int GetNextPacketSize(out uint frames);
    }

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    private struct WAVEFORMATEX
    {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    private const int SHARED = 0;
    private const int LOOPBACK = 0x00020000;
    private const int SILENT = 0x2;
    private const int TARGET_RATE = 22050;

    // Device switch or audio-service restart must not kill the helper: recreate
    // the stream on the current endpoint. Any other error is fatal - the module
    // then falls back to ffmpeg/metadata.
    private const int DEVICE_INVALIDATED = unchecked((int)0x88890004);
    private const int SERVICE_NOT_RUNNING = unchecked((int)0x88890010);
    private const int RESOURCES_INVALIDATED = unchecked((int)0x88890026);

    private static readonly Guid IID_CLIENT = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
    private static readonly Guid IID_CAPTURE = new Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317");

    public static void Stream()
    {
        // everStarted separates "endpoint disappeared mid-stream" (recreate the
        // stream) from "capture never came up" (fatal: module uses fallback).
        bool everStarted = false;
        int delay = 1000;
        while (true)
        {
            bool started = false;
            try
            {
                StreamOnce(ref started);
                return;
            }
            catch (COMException ex)
            {
                if (!(everStarted || started) || !Recoverable(ex.HResult))
                    throw;
                if (started) delay = 1000;
                Console.Error.WriteLine(
                    "wasapi endpoint lost (hr=0x" + ex.HResult.ToString("X8")
                    + "), reconnecting in " + delay + "ms");
                Thread.Sleep(delay);
                if (delay < 10000) delay *= 2;
            }
            if (started) everStarted = true;
        }
    }

    private static bool Recoverable(int hr)
    {
        return hr == DEVICE_INVALIDATED
            || hr == SERVICE_NOT_RUNNING
            || hr == RESOURCES_INVALIDATED;
    }

    private static void StreamOnce(ref bool started)
    {
        var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
        IMMDevice device;
        Check(enumerator.GetDefaultAudioEndpoint(EDataFlow.eRender, ERole.eConsole, out device), "endpoint");
        object obj;
        Guid iid = IID_CLIENT;
        Check(device.Activate(ref iid, 23, IntPtr.Zero, out obj), "activate");
        var client = (IAudioClient)obj;

        IntPtr mix;
        Check(client.GetMixFormat(out mix), "mix format");
        var fmt = (WAVEFORMATEX)Marshal.PtrToStructure(mix, typeof(WAVEFORMATEX));
        if (fmt.wBitsPerSample != 32)
            throw new InvalidOperationException("expected 32-bit float mix format, got " + fmt.wBitsPerSample);
        Check(client.Initialize(SHARED, LOOPBACK, 10000000, 0, mix, IntPtr.Zero), "initialize");
        Marshal.FreeCoTaskMem(mix);

        object capObj;
        Guid capIid = IID_CAPTURE;
        Check(client.GetService(ref capIid, out capObj), "service");
        var capture = (IAudioCaptureClient)capObj;
        Check(client.Start(), "start");
        started = true;

        var outs = Console.OpenStandardOutput();
        var outBuf = new byte[8192];
        int outLen = 0;
        double step = (double)fmt.nSamplesPerSec / TARGET_RATE;
        double nextOut = 0;
        long frame = 0;
        float prev = 0;
        var floats = new float[4096];

        while (true)
        {
            Thread.Sleep(10);
            uint packet;
            while (capture.GetNextPacketSize(out packet) == 0 && packet > 0)
            {
                IntPtr data;
                uint count;
                int flags;
                long dp, qp;
                Check(capture.GetBuffer(out data, out count, out flags, out dp, out qp), "buffer");
                bool silent = (flags & SILENT) != 0;
                int total = (int)count * fmt.nChannels;
                if (floats.Length < total) floats = new float[total];
                if (!silent) Marshal.Copy(data, floats, 0, total);

                for (int f = 0; f < count; f++)
                {
                    float mono = 0f;
                    if (!silent)
                        for (int c = 0; c < fmt.nChannels; c++) mono += floats[f * fmt.nChannels + c];
                    mono /= fmt.nChannels;

                    while (nextOut <= frame)
                    {
                        float t = (float)(nextOut - (frame - 1));
                        float v = frame == 0 ? mono : prev + (mono - prev) * t;
                        int s = (int)Math.Round(v * 32767.0);
                        if (s > 32767) s = 32767;
                        if (s < -32768) s = -32768;
                        outBuf[outLen++] = (byte)(s & 0xFF);
                        outBuf[outLen++] = (byte)((s >> 8) & 0xFF);
                        if (outLen >= outBuf.Length)
                        {
                            outs.Write(outBuf, 0, outLen);
                            outLen = 0;
                        }
                        nextOut += step;
                    }
                    prev = mono;
                    frame++;
                }
                capture.ReleaseBuffer(count);
            }
            if (outLen > 0) { outs.Write(outBuf, 0, outLen); outLen = 0; }
            outs.Flush();
        }
    }

    private static void Check(int hr, string stage)
    {
        if (hr != 0)
            throw new COMException("wasapi " + stage + " failed, hr=0x" + hr.ToString("X8"), hr);
    }
}
`;

/**
 * PowerShell-обёртка: компилирует C# и запускает поток в stdout. Ошибку пишем
 * в stderr сырыми UTF-8 байтами: на русской Windows хост отдаёт текст в
 * OEM-кодировке, и Node превращает причину отказа в `??????`.
 */
export const WASAPI_SCRIPT = `$ErrorActionPreference = "Stop"
$src = @'
${CS}
'@
Add-Type -TypeDefinition $src -ReferencedAssemblies "System.dll"
try { [MmaWasapiLoopback]::Stream() } catch {
    $bytes = [Text.Encoding]::UTF8.GetBytes($_.Exception.Message + "\`n")
    $err = [Console]::OpenStandardError()
    $err.Write($bytes, 0, $bytes.Length)
    $err.Flush()
    exit 1
}
`;

let cached: string | null = null;

/** Пишет хелпер в temp один раз и возвращает путь. */
export function wasapiScriptPath(): string {
  if (cached) return cached;
  const path = join(tmpdir(), "mma-wasapi-loopback.ps1");
  writeFileSync(path, WASAPI_SCRIPT, "utf8");
  cached = path;
  return path;
}
