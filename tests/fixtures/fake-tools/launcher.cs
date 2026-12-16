// Windows launcher of the fake yt-dlp (yt-dlp.mjs, ADR-100). install.ts compiles it to
// yt-dlp.exe with the csc.exe of the .NET Framework 4 that ships with Windows 10 and 11, so it
// needs no new dependency; it is C# 5, the language that compiler knows. Node refuses to spawn
// a .cmd without a shell, so a real executable is the only way to stand in for yt-dlp.exe.
// It runs yt-dlp.mjs on the Node.js named in yt-dlp.node, as a child, like the PyInstaller
// bootloader of the real yt-dlp.exe: a cancel must kill the tree (taskkill /T).
using System;
using System.Diagnostics;
using System.IO;
using System.Text;

static class Launcher
{
    // The quoting CommandLineToArgvW undoes: backslashes double only before a quote.
    static string Quote(string arg)
    {
        if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return arg;
        StringBuilder sb = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\') { slashes++; continue; }
            sb.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
            slashes = 0;
            sb.Append(c);
        }
        sb.Append('\\', slashes * 2).Append('"');
        return sb.ToString();
    }

    static int Main(string[] args)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string node = File.ReadAllText(Path.Combine(dir, "yt-dlp.node")).Trim();
        StringBuilder line = new StringBuilder(Quote(Path.Combine(dir, "yt-dlp.mjs")));
        foreach (string a in args) line.Append(' ').Append(Quote(a));
        ProcessStartInfo psi = new ProcessStartInfo(node, line.ToString());
        psi.UseShellExecute = false;
        psi.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1";
        using (Process p = Process.Start(psi))
        {
            p.WaitForExit();
            return p.ExitCode;
        }
    }
}
