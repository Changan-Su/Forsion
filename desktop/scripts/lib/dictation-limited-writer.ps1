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

    public static uint Start(string node, string script, string evidence) {
        var token = IntPtr.Zero;
        var restricted = IntPtr.Zero;
        var label = IntPtr.Zero;
        using (var current = Process.GetCurrentProcess()) {
            try {
                const uint tokenAccess = 0x008B; // ASSIGN_PRIMARY | DUPLICATE | QUERY | ADJUST_DEFAULT
                Check(OpenProcessToken(current.Handle, tokenAccess, out token), "OpenProcessToken");
                Check(CreateRestrictedToken(token, 1, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero,
                    out restricted), "CreateRestrictedToken(DISABLE_MAX_PRIVILEGE)");
                var sid = new SecurityIdentifier("S-1-16-8192");
                var bytes = new byte[sid.BinaryLength];
                sid.GetBinaryForm(bytes, 0);
                var offset = Marshal.SizeOf(typeof(SidAndAttributes));
                label = Marshal.AllocHGlobal(offset + bytes.Length);
                var sidPointer = IntPtr.Add(label, offset);
                Marshal.Copy(bytes, 0, sidPointer, bytes.Length);
                Marshal.StructureToPtr(new SidAndAttributes { Sid = sidPointer, Attributes = 0x20 }, label, false);
                Check(SetTokenInformation(restricted, 25, label, offset + bytes.Length), "SetTokenInformation(TokenIntegrityLevel)");
                var startup = new StartupInfo { cb = (uint)Marshal.SizeOf(typeof(StartupInfo)), desktop = "winsta0\\default" };
                var command = new StringBuilder("\"" + node + "\" --experimental-strip-types \"" + script + "\" \"" + evidence + "\" writer");
                ProcessInfo child;
                Check(CreateProcessAsUser(restricted, node, command, IntPtr.Zero, IntPtr.Zero, false, 0x08000000,
                    IntPtr.Zero, null, ref startup, out child), "CreateProcessAsUser");
                CloseHandle(child.process);
                CloseHandle(child.thread);
                return child.processId;
            } finally {
                if (label != IntPtr.Zero) Marshal.FreeHGlobal(label);
                if (restricted != IntPtr.Zero) CloseHandle(restricted);
                if (token != IntPtr.Zero) CloseHandle(token);
            }
        }
    }
}
'@
[DictationLimitedWriter]::Start($Node, $Script, $Evidence)
