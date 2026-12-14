using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace HdsStudioLauncher
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            string appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string pythonw = FindPythonw(appDir);
            if (string.IsNullOrEmpty(pythonw))
            {
                MessageBox.Show(
                    "\u672a\u627e\u5230 Python \u8fd0\u884c\u73af\u5883 (pythonw.exe)\u3002\n" +
                    "\u8bf7\u786e\u8ba4\u9879\u76ee\u76ee\u5f55\u4e0b\u5b58\u5728 .runtime-python\\pythonw.exe\uff0c\u6216\u5df2\u5c06 pythonw.exe \u52a0\u5165\u7cfb\u7edf PATH\u3002\n\n" +
                    "Python runtime (pythonw.exe) was not found.",
                    "HDS Studio",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return 1;
            }

            StringBuilder sb = new StringBuilder("-m hdsstudio.launcher");
            foreach (string arg in args)
            {
                sb.Append(' ').Append(QuoteArg(arg));
            }

            ProcessStartInfo psi = new ProcessStartInfo
            {
                FileName = pythonw,
                Arguments = sb.ToString(),
                WorkingDirectory = appDir,
                UseShellExecute = false,
                CreateNoWindow = true,
            };

            try
            {
                Process proc = Process.Start(psi);
                if (proc == null)
                {
                    MessageBox.Show(
                        "\u65e0\u6cd5\u542f\u52a8 HDS Studio \u540e\u53f0\u8fdb\u7a0b\u3002\nFailed to launch HDS Studio backend.",
                        "HDS Studio",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "\u542f\u52a8\u5931\u8d25\uff1a" + ex.Message + "\n\nFailed to launch: " + ex.Message,
                    "HDS Studio",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return 1;
            }

            return 0;
        }

        private static string FindPythonw(string appDir)
        {
            string[] localCandidates = new[]
            {
                Path.Combine(appDir, ".runtime-python", "pythonw.exe"),
                Path.Combine(appDir, ".venv", "Scripts", "pythonw.exe"),
            };
            foreach (string candidate in localCandidates)
            {
                if (File.Exists(candidate))
                {
                    return candidate;
                }
            }

            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            foreach (string rawDir in pathEnv.Split(Path.PathSeparator))
            {
                string dir = rawDir.Trim().Trim('"');
                if (string.IsNullOrEmpty(dir))
                {
                    continue;
                }
                try
                {
                    string candidate = Path.Combine(dir, "pythonw.exe");
                    if (File.Exists(candidate))
                    {
                        return candidate;
                    }
                }
                catch
                {
                    // Ignore malformed PATH entries
                }
            }
            return null;
        }

        private static string QuoteArg(string arg)
        {
            if (arg.Length == 0)
            {
                return "\"\"";
            }
            if (arg.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0)
            {
                return arg;
            }
            StringBuilder sb = new StringBuilder("\"");
            int backslashes = 0;
            foreach (char c in arg)
            {
                if (c == '\\')
                {
                    backslashes++;
                }
                else if (c == '"')
                {
                    sb.Append('\\', backslashes * 2 + 1).Append('"');
                    backslashes = 0;
                }
                else
                {
                    if (backslashes > 0)
                    {
                        sb.Append('\\', backslashes);
                        backslashes = 0;
                    }
                    sb.Append(c);
                }
            }
            if (backslashes > 0)
            {
                sb.Append('\\', backslashes * 2);
            }
            sb.Append('"');
            return sb.ToString();
        }
    }
}
