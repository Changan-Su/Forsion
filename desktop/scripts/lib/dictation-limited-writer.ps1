param([Parameter(Mandatory)][string]$Node, [Parameter(Mandatory)][string]$Script, [Parameter(Mandatory)][string]$Evidence)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_JOB -ne 'native-plugin') {
    throw 'Only run on the disposable Windows job.'
}
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
public static class DictationLimitedWriter {
    [StructLayout(LayoutKind.Sequential)]
    private struct SidAndAttributes { public IntPtr Sid; public uint Attributes; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo {
        public uint cb;
        public string reserved, desktop, title;
        public uint x, y, xSize, ySize, xChars, yChars, fill, flags;
        public ushort show, reserved2;
        public IntPtr reservedData, stdin, stdout, stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo { public IntPtr process, thread; public uint processId, threadId; }
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool CreateRestrictedToken(IntPtr token, uint flags, uint disableCount, IntPtr disable,
        uint deleteCount, IntPtr deleted, uint restrictCount, IntPtr restrict, out IntPtr result);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetTokenInformation(IntPtr token, int cls, IntPtr data, int size);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessAsUser(IntPtr token, string application, StringBuilder command,
        IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment,
        string directory, ref StartupInfo startup, out ProcessInfo process);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    private static void Check(bool ok, string api) {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), api);
    }

    private static IntPtr SidBuffer(string text, uint flags, out int size) {
        var sid = new SecurityIdentifier(text);
        var bytes = new byte[sid.BinaryLength];
        sid.GetBinaryForm(bytes, 0);
        var offset = Marshal.SizeOf(typeof(SidAndAttributes));
        size = offset + bytes.Length;
        var buffer = Marshal.AllocHGlobal(size);
        var sidPointer = IntPtr.Add(buffer, offset);
        Marshal.Copy(bytes, 0, sidPointer, bytes.Length);
        Marshal.StructureToPtr(new SidAndAttributes { Sid = sidPointer, Attributes = flags }, buffer, false);
        return buffer;
    }

    public static uint Start(string node, string script, string evidence) {
        var token = IntPtr.Zero;
        var restricted = IntPtr.Zero;
        var label = IntPtr.Zero;
        var adminGroup = IntPtr.Zero;
        using (var current = Process.GetCurrentProcess()) {
            try {
                const uint tokenAccess = 0x008B; // ASSIGN_PRIMARY | DUPLICATE | QUERY | ADJUST_DEFAULT
                Check(OpenProcessToken(current.Handle, tokenAccess, out token), "OpenProcessToken");
                int unusedSize;
                adminGroup = SidBuffer("S-1-5-32-544", 0, out unusedSize);
                Check(CreateRestrictedToken(token, 0, 1, adminGroup, 0, IntPtr.Zero, 0, IntPtr.Zero,
                    out restricted), "CreateRestrictedToken(deny-only Administrators)");
                int labelSize;
                label = SidBuffer("S-1-16-8192", 0x20, out labelSize);
                Check(SetTokenInformation(restricted, 25, label, labelSize), "SetTokenInformation(TokenIntegrityLevel)");
                var startup = new StartupInfo { cb = (uint)Marshal.SizeOf(typeof(StartupInfo)), desktop = "winsta0\\default" };
                var command = new StringBuilder("\"" + node + "\" --experimental-strip-types \"" + script + "\" \"" + evidence + "\" writer");
                ProcessInfo child;
                Check(CreateProcessAsUser(restricted, node, command, IntPtr.Zero, IntPtr.Zero, false, 0x08000000,
                    IntPtr.Zero, null, ref startup, out child), "CreateProcessAsUser");
                CloseHandle(child.process);
                CloseHandle(child.thread);
                return child.processId;
            } finally {
                if (adminGroup != IntPtr.Zero) Marshal.FreeHGlobal(adminGroup);
                if (label != IntPtr.Zero) Marshal.FreeHGlobal(label);
                if (restricted != IntPtr.Zero) CloseHandle(restricted);
                if (token != IntPtr.Zero) CloseHandle(token);
            }
        }
    }
}
'@
[DictationLimitedWriter]::Start($Node, $Script, $Evidence)
