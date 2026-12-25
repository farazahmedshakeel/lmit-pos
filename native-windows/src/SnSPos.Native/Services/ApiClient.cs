using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace SnSPos.Native.Services;

public sealed class ApiException : Exception
{
    public string Code { get; }
    public int Status { get; }
    public string StoreUrl { get; }
    public ApiException(string message, string code = "", int status = 0, string storeUrl = "") : base(message)
    {
        Code = code; Status = status; StoreUrl = storeUrl;
    }
}

public sealed class ApiClient
{
    private readonly HttpClient _http;
    private readonly CookieContainer _cookies = new();
    private readonly JsonSerializerOptions _json = new()
    {
        PropertyNameCaseInsensitive = true,
        NumberHandling = JsonNumberHandling.AllowReadingFromString,
    };

    public string Csrf { get; set; } = "";
    public string BaseUrl { get; }
    public event Action<string, string>? SessionChanged;

    public ApiClient(int port)
    {
        BaseUrl = $"http://127.0.0.1:{port}";
        var handler = new HttpClientHandler { CookieContainer = _cookies, UseCookies = true };
        _http = new HttpClient(handler) { BaseAddress = new Uri(BaseUrl), Timeout = TimeSpan.FromSeconds(30) };
    }

    public async Task<string> SendRawAsync(HttpMethod method, string path, string? jsonBody = null)
    {
        using var req = new HttpRequestMessage(method, path);
        if (jsonBody is not null) req.Content = new StringContent(jsonBody, Encoding.UTF8, "application/json");
        if (!string.IsNullOrEmpty(Csrf)) req.Headers.TryAddWithoutValidation("x-csrf-token", Csrf);
        HttpResponseMessage res;
        try { res = await _http.SendAsync(req); }
        catch (Exception) { throw new ApiException(Loc.T("تعذر الوصول إلى الخدمة المحلية. أعد تشغيل التطبيق.", "Could not reach the local service. Restart the app."), "offline"); }
        var text = await res.Content.ReadAsStringAsync();
        if (!res.IsSuccessStatusCode)
        {
            string code = "", message = "", storeUrl = "";
            try
            {
                using var doc = JsonDocument.Parse(text);
                if (doc.RootElement.TryGetProperty("error", out var err))
                {
                    if (err.TryGetProperty("code", out var c)) code = c.GetString() ?? "";
                    if (err.TryGetProperty("message", out var m)) message = m.GetString() ?? "";
                    if (err.TryGetProperty("storeUrl", out var u)) storeUrl = u.GetString() ?? "";
                }
            }
            catch { /* non JSON error */ }
            if (string.IsNullOrWhiteSpace(message)) message = $"HTTP {(int)res.StatusCode}";
            if (code == "licence_locked") message = Loc.T("الاتصال بالإنترنت وتسجيل الدخول مطلوبان للمتابعة.", "Connect to the internet and sign in to continue.");
            if (code == "machine_bound") message = Loc.T("هذا المتجر يعمل على جهاز كمبيوتر آخر.", "This store works on another computer.");
            throw new ApiException(message, code, (int)res.StatusCode, storeUrl);
        }
        return text;
    }

    public async Task<T> GetAsync<T>(string path)
        => JsonSerializer.Deserialize<T>(await SendRawAsync(HttpMethod.Get, path), _json)
           ?? throw new ApiException(Loc.T("رد غير صالح من الخدمة المحلية.", "Invalid reply from the local service."));

    public Task<string> GetRawAsync(string path) => SendRawAsync(HttpMethod.Get, path);

    public async Task<T> PostAsync<T>(string path, object? body = null)
        => JsonSerializer.Deserialize<T>(await SendRawAsync(HttpMethod.Post, path, JsonSerializer.Serialize(body ?? new { }, _json)), _json)
           ?? throw new ApiException(Loc.T("رد غير صالح من الخدمة المحلية.", "Invalid reply from the local service."));

    public async Task<T> PutAsync<T>(string path, object body)
        => JsonSerializer.Deserialize<T>(await SendRawAsync(HttpMethod.Put, path, JsonSerializer.Serialize(body, _json)), _json)
           ?? throw new ApiException(Loc.T("رد غير صالح من الخدمة المحلية.", "Invalid reply from the local service."));

    public async Task<T> PostRawAsync<T>(string path, string rawJson)
        => JsonSerializer.Deserialize<T>(await SendRawAsync(HttpMethod.Post, path, rawJson), _json)
           ?? throw new ApiException(Loc.T("رد غير صالح من الخدمة المحلية.", "Invalid reply from the local service."));

    public Task DeleteAsync(string path) => SendRawAsync(HttpMethod.Delete, path);

    public Task<ApiState> GetStateAsync() => GetAsync<ApiState>("/api/state");

    public void RestoreSession(string sid, string csrf)
    {
        if (string.IsNullOrWhiteSpace(sid)) return;
        _cookies.Add(new Uri(BaseUrl), new Cookie("pos_sid", sid) { Path = "/" });
        Csrf = csrf;
    }

    public async Task<LoginResult> LoginAsync(string identifier, string secret)
    {
        var result = await PostAsync<LoginResult>("/api/login", string.IsNullOrWhiteSpace(identifier)
            ? new { password = secret }
            : new { identifier, secret });
        Csrf = result.Csrf;
        var sid = _cookies.GetCookies(new Uri(BaseUrl))["pos_sid"]?.Value;
        if (!string.IsNullOrWhiteSpace(sid)) SessionChanged?.Invoke(sid, result.Csrf);
        return result;
    }

    public Task<CloudStatus> GetCloudStatusAsync() => GetAsync<CloudStatus>("/local-cloud/status");
}
