using System;
using System.Collections.Specialized;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public sealed class DictationClipboardOwner : NativeWindow, IDisposable
{
    private const uint BitmapFormat = 2;
    private const uint Dib = 8;
    private const uint UnicodeText = 13;
    private const uint FileDrop = 15;
    private const string Prior = "Synthetic pre-dictation text";
    private readonly string evidence;
    private readonly uint custom;
    private readonly uint historyFormat;
    private readonly uint roamingFormat;
    private readonly System.Windows.Forms.Timer timer;
    private int delay;
    private bool declining;

    [DllImport("user32.dll", SetLastError = true)] private static extern bool OpenClipboard(IntPtr window);
    [DllImport("user32.dll")] private static extern bool CloseClipboard();
    [DllImport("user32.dll")] private static extern bool EmptyClipboard();
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetClipboardData(uint format, IntPtr data);
    [DllImport("user32.dll")] private static extern IntPtr GetClipboardData(uint format);
    [DllImport("user32.dll")] private static extern bool IsClipboardFormatAvailable(uint format);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern uint RegisterClipboardFormat(string name);
    [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();
    [DllImport("kernel32.dll")] private static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
    [DllImport("kernel32.dll")] private static extern IntPtr GlobalLock(IntPtr memory);
    [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(IntPtr memory);
    [DllImport("kernel32.dll")] private static extern IntPtr GlobalFree(IntPtr memory);
    [DllImport("kernel32.dll")] private static extern UIntPtr GlobalSize(IntPtr memory);
    [DllImport("gdi32.dll")] private static extern uint GetObjectType(IntPtr handle);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr handle);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern uint DragQueryFile(IntPtr drop, uint index, StringBuilder path, uint capacity);

    public DictationClipboardOwner(string folder)
    {
        evidence = folder;
        custom = RegisterClipboardFormat("Forsion QA native delayed format");
        historyFormat = RegisterClipboardFormat("CanIncludeInClipboardHistory");
        roamingFormat = RegisterClipboardFormat("CanUploadToCloudClipboard");
        if (custom == 0) throw new InvalidOperationException("RegisterClipboardFormat failed.");
        CreateHandle(new CreateParams { Caption = "Forsion synthetic clipboard provider" });
        timer = new System.Windows.Forms.Timer { Interval = 35 };
        timer.Tick += Poll;
        timer.Start();
        Receipt("provider.ready", custom.ToString());
    }

    private void Receipt(string name, string value)
    {
        File.WriteAllText(Path.Combine(evidence, name), value, new UTF8Encoding(false));
    }

    private void Open()
    {
        for (int attempt = 0; attempt < 20; attempt++)
        {
            if (OpenClipboard(Handle)) return;
            Thread.Sleep(25);
        }
        throw new InvalidOperationException("OpenClipboard failed.");
    }

    private static bool SetMemory(uint format, byte[] bytes)
    {
        var handle = GlobalAlloc(2, (UIntPtr)bytes.Length); // GMEM_MOVEABLE
        if (handle == IntPtr.Zero) return false;
        var address = GlobalLock(handle);
        if (address != IntPtr.Zero)
        {
            Marshal.Copy(bytes, 0, address, bytes.Length);
            GlobalUnlock(handle);
            if (SetClipboardData(format, handle) != IntPtr.Zero) return true;
        }
        GlobalFree(handle);
        return false;
    }

    private void Seed(string mode, int waitMs)
    {
        declining = mode == "unavailable";
        delay = waitMs;
        if (mode == "winforms")
        {
            using (var image = new Bitmap(4, 4, System.Drawing.Imaging.PixelFormat.Format24bppRgb))
            {
                image.SetPixel(0, 0, Color.Red);
                image.SetPixel(3, 3, Color.Lime);
                Clipboard.SetImage(image);
            }
            return;
        }
        if (mode == "filedrop")
        {
            var files = new StringCollection();
            foreach (string file in new[] { "Forsion A.txt", "Forsion \\u4e2d\\u6587.txt" })
            {
                string fullPath = Path.Combine(evidence, file);
                File.WriteAllText(fullPath, "Synthetic clipboard fixture");
                files.Add(fullPath);
            }
            Clipboard.SetFileDropList(files);
            return;
        }
        Open();
        try
        {
            if (!EmptyClipboard()) throw new InvalidOperationException("EmptyClipboard failed.");
            if (mode == "empty") return;
            if (!SetMemory(UnicodeText, Encoding.Unicode.GetBytes(Prior + "\0")))
                throw new InvalidOperationException("Could not seed baseline Unicode text.");
            if (mode == "bitmap")
            {
                using (var image = new Bitmap(4, 4))
                {
                    image.SetPixel(0, 0, Color.Red);
                    image.SetPixel(3, 3, Color.Lime);
                    var handle = image.GetHbitmap();
                    if (SetClipboardData(BitmapFormat, handle) == IntPtr.Zero)
                    {
                        DeleteObject(handle);
                        throw new InvalidOperationException("Failed to seed a native HBITMAP.");
                    }
                }
            }
            if (mode == "dib")
            {
                using (var image = new Bitmap(4, 4, System.Drawing.Imaging.PixelFormat.Format24bppRgb))
                using (var file = new MemoryStream())
                {
                    image.SetPixel(0, 0, Color.Red);
                    image.SetPixel(3, 3, Color.Lime);
                    image.Save(file, System.Drawing.Imaging.ImageFormat.Bmp);
                    var bytes = file.ToArray();
                    const int bitmapFileHeader = 14;
                    var dib = new byte[bytes.Length - bitmapFileHeader];
                    Array.Copy(bytes, bitmapFileHeader, dib, 0, dib.Length);
                    if (!SetMemory(Dib, dib)) throw new InvalidOperationException("Failed to seed the native DIB.");
                }
            }
            if (mode == "delayed" || declining) SetClipboardData(custom, IntPtr.Zero);
        }
        finally { CloseClipboard(); }

        if ((mode == "delayed" || declining) && !IsClipboardFormatAvailable(custom))
            throw new InvalidOperationException("Windows did not register the delayed format on the clipboard.");
    }

    private void ReadClipboard()
    {
        Open();
        try
        {
            var text = GetClipboardData(UnicodeText);
            string value = text == IntPtr.Zero ? "" : ReadText(text);
            var bitmap = GetClipboardData(BitmapFormat);
            uint type = bitmap == IntPtr.Zero ? 0 : GetObjectType(bitmap);
            string pixels = "";
            if (bitmap != IntPtr.Zero && type == 7) // OBJ_BITMAP
            {
                using (var copy = Image.FromHbitmap(bitmap))
                    pixels = copy.GetPixel(0, 0).ToArgb().ToString("X8") + ":" + copy.GetPixel(3, 3).ToArgb().ToString("X8");
            }
            string dibHash = DibHash();
            Receipt("provider.read", string.Join("|", value, type.ToString(), pixels,
                IsClipboardFormatAvailable(custom).ToString(), GetClipboardSequenceNumber().ToString(),
                ReadDword(historyFormat), ReadDword(roamingFormat), dibHash, ReadFileDrop()));
        }
        finally { CloseClipboard(); }
    }

    private static string ReadText(IntPtr handle)
    {
        var memory = GlobalLock(handle);
        if (memory == IntPtr.Zero) return "";
        try { return Marshal.PtrToStringUni(memory); }
        finally { GlobalUnlock(handle); }
    }

    private static string ReadDword(uint format)
    {
        var handle = GetClipboardData(format);
        if (handle == IntPtr.Zero) return "missing";
        if (GlobalSize(handle).ToUInt64() < sizeof(int)) return "short";
        var memory = GlobalLock(handle);
        if (memory == IntPtr.Zero) return "locked";
        try { return Marshal.ReadInt32(memory).ToString(); }
        finally { GlobalUnlock(handle); }
    }

    private string DibHash()
    {
        var handle = GetClipboardData(Dib);
        if (handle == IntPtr.Zero) return "missing";
        int size = checked((int)GlobalSize(handle).ToUInt64());
        if (size == 0) return "invalid";
        var address = GlobalLock(handle);
        if (address == IntPtr.Zero) return "invalid";
        try
        {
            var bytes = new byte[size];
            Marshal.Copy(address, bytes, 0, size);
            Receipt("provider.dib-bytes", BitConverter.ToString(bytes, 0, Math.Min(bytes.Length, 512)));
            using (var hash = SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", "");
        }
        finally { GlobalUnlock(handle); }
    }

    private static string ReadFileDrop()
    {
        var drop = GetClipboardData(FileDrop);
        if (drop == IntPtr.Zero) return "";
        uint count = DragQueryFile(drop, uint.MaxValue, null, 0);
        var files = new string[count];
        for (uint i = 0; i < count; i++)
        {
            uint length = DragQueryFile(drop, i, null, 0);
            var name = new StringBuilder((int)length + 1);
            DragQueryFile(drop, i, name, (uint)name.Capacity);
            files[i] = Path.GetFileName(name.ToString());
        }
        return string.Join(";", files);
    }

    private void Poll(object sender, EventArgs args)
    {
        string request = Path.Combine(evidence, "provider.request");
        if (!File.Exists(request)) return;
        string[] parts = File.ReadAllText(request).Trim().Split(' ');
        File.Delete(request);
        try
        {
            switch (parts[0])
            {
                case "stop":
                    Application.ExitThread();
                    return;
                case "read":
                    ReadClipboard();
                    return;
                case "lock":
                    Open();
                    try
                    {
                        Receipt("provider.locked", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString());
                        var hold = Stopwatch.StartNew();
                        var unlock = Path.Combine(evidence, "provider.unlock");
                        int duration = int.Parse(parts[1]);
                        while (hold.ElapsedMilliseconds < duration && !File.Exists(unlock)) Thread.Sleep(10);
                    }
                    finally { CloseClipboard(); }
                    Receipt("provider.released", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString());
                    return;
                default:
                    Seed(parts[0], parts.Length == 2 ? int.Parse(parts[1]) : 0);
                    Receipt("provider.seed", GetClipboardSequenceNumber().ToString());
                    return;
            }
        }
        catch (Exception error) { Receipt("provider.error", error.ToString()); }
    }

    protected override void WndProc(ref Message message)
    {
        const int RenderFormat = 0x0305;
        if (message.Msg != RenderFormat || message.WParam.ToInt64() != custom)
        {
            base.WndProc(ref message);
            return;
        }
        Receipt("provider.render", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString());
        if (delay > 0) Thread.Sleep(delay);
        bool sent = !declining && SetMemory(custom, new byte[] { 14, 51, 97, 117 });
        Receipt("provider.rendered", sent.ToString() + ":" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        message.Result = IntPtr.Zero;
    }

    public void Dispose()
    {
        timer.Dispose();
        DestroyHandle();
    }
}
