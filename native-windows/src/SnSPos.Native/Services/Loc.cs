using System.Globalization;
using System.IO;
using System.Text.Json;
using System.Windows;

namespace SnSPos.Native;

public static class Loc
{
    private static readonly string PrefFile = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "SnS PoS Native", "prefs.json");

    public static bool IsArabic { get; private set; } = true;
    public static FlowDirection Direction => IsArabic ? FlowDirection.RightToLeft : FlowDirection.LeftToRight;
    public static string T(string ar, string en) => IsArabic ? ar : en;

    public static void Load()
    {
        try
        {
            if (!File.Exists(PrefFile)) return;
            using var doc = JsonDocument.Parse(File.ReadAllText(PrefFile));
            if (doc.RootElement.TryGetProperty("lang", out var lang))
                IsArabic = !string.Equals(lang.GetString(), "en", StringComparison.OrdinalIgnoreCase);
        }
        catch { /* keep Arabic */ }
    }

    public static void SetLanguage(bool arabic)
    {
        IsArabic = arabic;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(PrefFile)!);
            File.WriteAllText(PrefFile, JsonSerializer.Serialize(new { lang = arabic ? "ar" : "en" }));
        }
        catch { /* preference is optional */ }
    }

    public static string Money(long halalas) => (halalas / 100.0).ToString("0.00", CultureInfo.InvariantCulture);
    public static string Money(double halalas) => (halalas / 100.0).ToString("0.00", CultureInfo.InvariantCulture);
    public static string Qty(double qty) => qty == Math.Floor(qty)
        ? ((long)qty).ToString(CultureInfo.InvariantCulture)
        : qty.ToString("0.###", CultureInfo.InvariantCulture);
    public static string When(long ts) => DateTimeOffset.FromUnixTimeMilliseconds(ts).ToLocalTime().ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture);
}
