using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.Json;

namespace SnSPos.Native.Services;

public static class Backend
{
    public static BackendHost Current { get; set; } = null!;
}

public sealed class BackendHost
{
    private readonly Process _proc;
    private readonly int _controlPort;
    private readonly string _token;
    private readonly StringBuilder _stderr = new();
    public ApiClient Api { get; }
    public string DataDir { get; }
    public int Port { get; }

    private BackendHost(Process proc, ApiClient api, string dataDir, int port, int controlPort, string token)
    {
        _proc = proc; Api = api; DataDir = dataDir; Port = port; _controlPort = controlPort; _token = token;
    }

    public static async Task<BackendHost> StartAsync(bool testEdition)
    {
        var baseDir = AppContext.BaseDirectory;
        var sidecar = Path.Combine(baseDir, "backend", "sidecar.mjs");
        if (!File.Exists(sidecar))
            throw new FileNotFoundException(Loc.T("ملفات الخدمة المحلية غير موجودة.", "The local service files are missing."), sidecar);
        var bundledNode = Path.Combine(baseDir, "node.exe");
        var node = File.Exists(bundledNode) ? bundledNode : "node";
        var psi = new ProcessStartInfo
        {
            FileName = node,
            Arguments = $"\"{sidecar}\"{(testEdition ? " --test" : "")}",
            WorkingDirectory = baseDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
        var ready = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var error = new StringBuilder();
        void Fail(string why)
        {
            string tail;
            lock (error) tail = error.ToString();
            ready.TrySetException(new Exception(why + (string.IsNullOrWhiteSpace(tail) ? "" : "\n" + tail)));
        }
        proc.OutputDataReceived += (_, e) =>
        {
            if (e.Data is null) return;
            if (e.Data.StartsWith("SNS_READY ", StringComparison.Ordinal)) ready.TrySetResult(e.Data.Substring("SNS_READY ".Length));
        };
        proc.ErrorDataReceived += (_, e) =>
        {
            if (e.Data is null) return;
            lock (error)
            {
                error.AppendLine(e.Data);
                if (error.Length > 4000) error.Remove(0, error.Length - 4000);
            }
        };
        proc.Exited += (_, _) => Fail(Loc.T("توقفت الخدمة المحلية قبل أن تصبح جاهزة.", "The local service stopped before it became ready."));
        if (!proc.Start()) throw new Exception(Loc.T("تعذر تشغيل خدمة Node المحلية.", "Could not start the local Node service."));
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();
        string payload;
        try { payload = await ready.Task.WaitAsync(TimeSpan.FromSeconds(35)); }
        catch (TimeoutException)
        {
            try { proc.Kill(true); } catch { /* ignore */ }
            throw new Exception(Loc.T("استغرق تشغيل الخدمة المحلية وقتاً طويلاً.", "The local service took too long to start."));
        }
        using var doc = JsonDocument.Parse(payload);
        var root = doc.RootElement;
        var port = root.GetProperty("port").GetInt32();
        var controlPort = root.GetProperty("controlPort").GetInt32();
        var token = root.GetProperty("token").GetString() ?? "";
        var dataDir = root.GetProperty("dataDir").GetString() ?? "";
        return new BackendHost(proc, new ApiClient(port), dataDir, port, controlPort, token);
    }

    public async Task<BackupResult> CreateBackupAsync()
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(60) };
        using var req = new HttpRequestMessage(HttpMethod.Post, $"http://127.0.0.1:{_controlPort}/backup");
        req.Headers.TryAddWithoutValidation("x-native-token", _token);
        using var res = await http.SendAsync(req);
        var text = await res.Content.ReadAsStringAsync();
        var result = JsonSerializer.Deserialize<BackupResult>(text, new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
            ?? new BackupResult { Ok = false, Message = text };
        return result;
    }

    public async Task StopAsync()
    {
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
            using var req = new HttpRequestMessage(HttpMethod.Post, $"http://127.0.0.1:{_controlPort}/shutdown");
            req.Headers.TryAddWithoutValidation("x-native-token", _token);
            using var res = await http.SendAsync(req);
        }
        catch { /* process may already be gone */ }
        try
        {
            if (!_proc.HasExited) _proc.WaitForExit(1500);
            if (!_proc.HasExited) _proc.Kill(true);
        }
        catch { /* ignore */ }
        _proc.Dispose();
    }
}
