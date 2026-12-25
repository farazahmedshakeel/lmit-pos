using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace SnSPos.Native.Services;

public sealed class LabelPrefs
{
    [JsonPropertyName("size")] public string Size { get; set; } = "50x30";
    [JsonPropertyName("layout")] public string Layout { get; set; } = "roll";
    [JsonPropertyName("copies")] public int Copies { get; set; } = 1;
    [JsonPropertyName("name")] public bool Name { get; set; } = true;
    [JsonPropertyName("both")] public bool Both { get; set; }
    [JsonPropertyName("price")] public bool Price { get; set; } = true;
    [JsonPropertyName("barcode")] public bool Barcode { get; set; } = true;
    [JsonPropertyName("store")] public bool Store { get; set; }
    [JsonPropertyName("printer")] public string Printer { get; set; } = "";
}

/// <summary>Window-level print and label options, kept on this computer like the web app's local storage.</summary>
public sealed class UiPrefs
{
    [JsonPropertyName("windows_printer")] public string WindowsPrinter { get; set; } = "";
    [JsonPropertyName("print_mode")] public string PrintMode { get; set; } = "auto";
    // Three independent preview switches. Null means "not saved yet": the receipt
    // switch then falls back to the old print mode so existing installs keep their choice.
    [JsonPropertyName("receipt_preview")] public bool? ReceiptPreview { get; set; }
    [JsonPropertyName("label_preview")] public bool? LabelPreview { get; set; }
    [JsonPropertyName("report_preview")] public bool? ReportPreview { get; set; }
    [JsonIgnore] public bool ShowReceiptPreview => ReceiptPreview ?? (PrintMode == "preview");
    [JsonIgnore] public bool ShowLabelPreview => LabelPreview ?? false;
    [JsonIgnore] public bool ShowReportPreview => ReportPreview ?? false;

    public void SetPreview(string kind, bool on)
    {
        switch (kind)
        {
            case "receipt": ReceiptPreview = on; PrintMode = on ? "preview" : "auto"; break;
            case "label": LabelPreview = on; break;
            case "report": ReportPreview = on; break;
        }
    }
    [JsonPropertyName("agent_url")] public string AgentUrl { get; set; } = "http://127.0.0.1:17890";
    [JsonPropertyName("agent_token")] public string AgentToken { get; set; } = "";
    [JsonPropertyName("label")] public LabelPrefs Label { get; set; } = new();

    private static readonly JsonSerializerOptions Json = new() { WriteIndented = true };
    private static string? _path;

    private static string PrefPath
    {
        get
        {
            if (_path is not null) return _path;
            var dir = Environment.GetEnvironmentVariable("SNS_DATA_DIR");
            if (string.IsNullOrWhiteSpace(dir))
                dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SnS PoS Native");
            _path = Path.Combine(dir, "ui-prefs.json");
            return _path;
        }
    }

    public static UiPrefs Current { get; private set; } = Load();

    public static UiPrefs Load()
    {
        try
        {
            if (File.Exists(PrefPath))
            {
                var loaded = JsonSerializer.Deserialize<UiPrefs>(File.ReadAllText(PrefPath), Json);
                if (loaded is not null)
                {
                    loaded.Label ??= new LabelPrefs();
                    if (loaded.PrintMode != "preview") loaded.PrintMode = "auto";
                    if (string.IsNullOrWhiteSpace(loaded.AgentUrl)) loaded.AgentUrl = "http://127.0.0.1:17890";
                    loaded.AgentUrl = loaded.AgentUrl.TrimEnd('/');
                    return loaded;
                }
            }
        }
        catch { /* defaults are safe */ }
        return new UiPrefs();
    }

    public void Save()
    {
        try
        {
            var dir = Path.GetDirectoryName(PrefPath);
            if (!string.IsNullOrWhiteSpace(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(PrefPath, JsonSerializer.Serialize(this, Json));
        }
        catch { /* preference is optional */ }
    }

    public static void Reload() => Current = Load();
}
