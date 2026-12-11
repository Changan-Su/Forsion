// Optional current-user NSIS path. The helper and its index come from the
// verified installer. No helper, index or staging directory is installed.
using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]

internal static class WindowsPayloadUpdate {
    static readonly StringComparer Paths = StringComparer.OrdinalIgnoreCase;
    [DllImport("ktmw32.dll", SetLastError = true)] static extern SafeFileHandle CreateTransaction(IntPtr security, IntPtr id, uint options, uint isolation, uint flags, uint timeout, IntPtr description);
    [DllImport("ktmw32.dll", SetLastError = true)] static extern bool CommitTransaction(SafeFileHandle tx);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool MoveFileTransacted(string from, string to, IntPtr callback, IntPtr data, uint flags, SafeFileHandle tx);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool DeleteFileTransacted(string file, SafeFileHandle tx);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool RemoveDirectoryTransacted(string dir, SafeFileHandle tx);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateDirectoryTransacted(string template, string dir, IntPtr security, SafeFileHandle tx);

    static void Require(bool ok) {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    static void Inventory(DirectoryInfo dir, Dictionary<string, long> files, HashSet<string> directories) {
        if ((dir.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("Linked install directory");
        foreach (FileSystemInfo item in dir.EnumerateFileSystemInfos()) {
            if ((item.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("Linked install entry");
            DirectoryInfo child = item as DirectoryInfo;
            if (child != null) {
                directories.Add(child.FullName);
                Inventory(child, files, directories);
            } else files.Add(item.FullName, ((FileInfo)item).Length);
        }
    }

    static string Digest(FileStream stream, SHA256 hash, byte[] buffer) {
        hash.Initialize();
        int count;
        while ((count = stream.Read(buffer, 0, buffer.Length)) > 0)
            hash.TransformBlock(buffer, 0, count, null, 0);
        hash.TransformFinalBlock(buffer, 0, 0);
        return Convert.ToBase64String(hash.Hash);
    }

    static void Stage(string archive, string scratch, string group, Dictionary<string, string> changed) {
        if (changed.Count == 0) return;
        string list = Path.Combine(scratch, group + ".txt");
        File.WriteAllLines(list, changed.Keys, new UTF8Encoding(false));
        string output = Path.Combine(scratch, group);
        var start = new ProcessStartInfo {
            FileName = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "7za.exe"),
            Arguments = "x -t7z -y -spd -scsUTF-8 -bso0 -bsp0 \"-o" + output + "\" \"-i@" + list + "\" -- \"" + archive + "\"",
            WorkingDirectory = scratch, UseShellExecute = false, CreateNoWindow = true
        };
        using (var child = Process.Start(start)) {
            child.WaitForExit();
            if (child.ExitCode != 0) throw new IOException("Cannot extract changed files");
        }
        using (var sha = new SHA256Cng()) {
            var buffer = new byte[128 * 1024];
            foreach (var pair in changed) {
                using (var staged = File.OpenRead(Path.Combine(output, pair.Key))) {
                    if (Digest(staged, sha, buffer) != pair.Value) throw new InvalidDataException("Staged file does not match installer");
                }
            }
        }
    }

    static void Apply(string archive, string root, string scratch, string uninstaller, string index, ConcurrentBag<FileStream> reused) {
        // Exact-case sets also repair a release that only changed the case of a path.
        var files = new Dictionary<string, long>(StringComparer.Ordinal);
        var dirs = new HashSet<string>(StringComparer.Ordinal);
        Inventory(new DirectoryInfo(root), files, dirs);
        if (!files.Remove(Path.Combine(root, uninstaller))) throw new IOException("Missing installed uninstaller");
        var create = new List<string>();
        var changed = new Dictionary<string, string>(Paths);
        var knownChanged = new Dictionary<string, string>(Paths);
        long knownBytes = 0;
        var seen = new HashSet<string>(Paths);
        var existing = new List<KeyValuePair<string, string>>();
        foreach (string line in File.ReadLines(index)) {
            int tab = line.IndexOf('\t');
            if (tab < 1) throw new InvalidDataException("Invalid payload index");
            string digest = line.Substring(0, tab), rel = line.Substring(tab + 1);
            long targetSize = -1;
            int separator = rel.IndexOf('\t');
            if (separator >= 0) {
                if (!Int64.TryParse(rel.Substring(0, separator), out targetSize) || targetSize < 0 || digest == "D")
                    throw new InvalidDataException("Invalid target file size");
                rel = rel.Substring(separator + 1);
            }
            string path = Path.GetFullPath(Path.Combine(root, rel));
            if (!String.Equals(path, root + "\\" + rel, StringComparison.Ordinal) || rel.IndexOf(':') >= 0 ||
                Paths.Equals(rel, uninstaller) || !seen.Add(rel)) throw new InvalidDataException("Unexpected archive path");
            if (digest == "D") {
                if (!dirs.Remove(path)) create.Add(path);
            } else {
                long installedSize;
                if (files.TryGetValue(path, out installedSize) && (targetSize < 0 || installedSize == targetSize)) {
                    existing.Add(new KeyValuePair<string, string>(rel, digest));
                } else {
                    knownChanged.Add(rel, digest);
                    if (targetSize > 0) knownBytes += targetSize;
                }
                files.Remove(path);
            }
        }
        if (seen.Count == 0) throw new InvalidDataException("Empty payload index");
        // Bound concurrent opens and reuse one buffer per reader. Keep verified
        // handles read-only until commit so the bytes we reuse cannot change.
        int workers = Math.Min(4, Environment.ProcessorCount);
        Action compare = () => Parallel.For(0, workers, worker => {
            var buffer = new byte[128 * 1024];
            using (var sha = new SHA256Cng()) {
                for (int i = worker; i < existing.Count; i += workers) {
                    var item = existing[i];
                    var local = new FileStream(Path.Combine(root, item.Key), FileMode.Open, FileAccess.Read, FileShare.Read, 1, FileOptions.SequentialScan);
                    try {
                        if (Digest(local, sha, buffer) == item.Value) {
                            reused.Add(local);
                            local = null;
                        } else lock (changed) changed.Add(item.Key, item.Value);
                    } finally { if (local != null) local.Dispose(); }
                }
            }
        });
        // Size can rule out equality. Only a verified hash can establish it.
        // Each decoder gets a disjoint list and output directory. Join both
        // before starting a transaction or returning to the installer.
        if (workers > 1 && existing.Count > 0 && knownBytes >= 16 * 1024 * 1024) {
            Parallel.Invoke(() => Stage(archive, scratch, "sized", knownChanged), () => {
                compare();
                Stage(archive, scratch, "files", changed);
            });
        } else {
            compare();
            foreach (var pair in knownChanged) changed.Add(pair.Key, pair.Value);
            knownChanged.Clear();
            Stage(archive, scratch, "files", changed);
        }

        // Closing the last transaction handle rolls back even on process death.
        // MOVEFILE_COPY_ALLOWED is unset, so a cross-volume stage cannot commit.
        string pending = Path.Combine(scratch, "pending");
        File.WriteAllBytes(pending, new byte[0]);
        using (var tx = CreateTransaction(IntPtr.Zero, IntPtr.Zero, 0, 0, 0, 0, IntPtr.Zero)) {
            Require(!tx.IsInvalid);
            foreach (string path in files.Keys) Require(DeleteFileTransacted(path, tx));
            var remove = new List<string>(dirs);
            remove.Sort((a,b) => b.Length.CompareTo(a.Length));
            foreach (string path in remove) Require(RemoveDirectoryTransacted(path, tx));
            create.Sort((a,b) => a.Length.CompareTo(b.Length));
            foreach (string path in create) Require(CreateDirectoryTransacted(null, path, IntPtr.Zero, tx));
            foreach (string rel in changed.Keys)
                Require(MoveFileTransacted(Path.Combine(scratch, "files", rel), Path.Combine(root, rel), IntPtr.Zero, IntPtr.Zero, 1, tx));
            foreach (string rel in knownChanged.Keys)
                Require(MoveFileTransacted(Path.Combine(scratch, "sized", rel), Path.Combine(root, rel), IntPtr.Zero, IntPtr.Zero, 1, tx));
            Require(MoveFileTransacted(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "payload-uninstall.exe"),
                Path.Combine(root, uninstaller), IntPtr.Zero, IntPtr.Zero, 1, tx));
            Require(MoveFileTransacted(pending, Path.Combine(scratch, "committed"), IntPtr.Zero, IntPtr.Zero, 0, tx));
            Require(CommitTransaction(tx));
        }
    }

    // Use the same Win32_Process provider as builder's normal PowerShell
    // check. Any busy or inconclusive result delegates closing/retries to NSIS.
    static bool InstallationIdle(string root, string exe) {
        string prefix = Path.GetFullPath(root).TrimEnd('\\') + "\\";
        using (var query = new ManagementObjectSearcher("SELECT Name, ExecutablePath FROM Win32_Process"))
        using (var processes = query.Get()) {
            bool sawSelf = false;
            string self = Process.GetCurrentProcess().MainModule.FileName;
            foreach (ManagementObject process in processes) using (process) {
                string path = process["ExecutablePath"] as string;
                if (Paths.Equals(path, self)) sawSelf = true;
                if (path == null ? Paths.Equals(process["Name"] as string, exe) : path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                    return false;
            }
            return sawSelf;
        }
    }

    public static int Main(string[] args) {
        var reused = new ConcurrentBag<FileStream>();
        try {
            if (args.Length == 3 && args[0] == "--idle") return InstallationIdle(args[1], args[2]) ? 0 : 1;
            if (args.Length != 5 || Path.GetFileName(args[3]) != args[3]) return 1;
            Apply(Path.GetFullPath(args[0]), Path.GetFullPath(args[1]), Path.GetFullPath(args[2]), args[3], args[4], reused);
            return 0;
        } catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
        finally { foreach (var stream in reused) stream.Dispose(); }
    }
}
