using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Smart Center: daily overview, attention alerts and reorder suggestions.</summary>
public sealed class InsightsView : UserControl
{
    private sealed class NoteRow
    {
        public string SeverityText { get; init; } = "";
        public string Text { get; init; } = "";
    }

    private sealed class ForecastRow
    {
        public string Name { get; init; } = "";
        public string StockText { get; init; } = "";
        public string DaysText { get; init; } = "";
        public string StatusText { get; init; } = "";
        public string SuggestText { get; init; } = "";
    }

    private readonly AppSession _session;
    private readonly WrapPanel _kpis = new() { Margin = new Thickness(0, 0, 0, 6) };
    private readonly TextBlock _headline = new() { FontSize = 15, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 8), TextWrapping = TextWrapping.Wrap };
    private readonly DataGrid _notes = new() { Height = 200, Margin = new Thickness(0, 0, 0, 8) };
    private readonly DataGrid _forecast = new() { Height = 280 };
    private readonly TextBlock _status = Ui.Status();

    public InsightsView(AppSession session)
    {
        _session = session;
        FlowDirection = Loc.Direction;
        Ui.Col(_notes, Loc.T("الأهمية", "Severity"), nameof(NoteRow.SeverityText), 0.5, 80);
        Ui.Col(_notes, Loc.T("التنبيه", "Alert"), nameof(NoteRow.Text), 3);
        Ui.Col(_forecast, Loc.T("المنتج", "Product"), nameof(ForecastRow.Name), 1.8);
        Ui.Col(_forecast, Loc.T("المخزون", "Stock"), nameof(ForecastRow.StockText), 0.6, 70);
        Ui.Col(_forecast, Loc.T("يكفي (أيام)", "Days left"), nameof(ForecastRow.DaysText), 0.7, 85);
        Ui.Col(_forecast, Loc.T("الحالة", "Status"), nameof(ForecastRow.StatusText), 0.7, 80);
        Ui.Col(_forecast, Loc.T("اقتراح الطلب", "Reorder qty"), nameof(ForecastRow.SuggestText), 0.7, 90);

        var kpiCard = new StackPanel();
        kpiCard.Children.Add(_headline);
        kpiCard.Children.Add(_kpis);
        var notesCard = new StackPanel();
        notesCard.Children.Add(Ui.SectionTitle(Loc.T("يحتاج انتباهك", "Needs your attention")));
        notesCard.Children.Add(_notes);
        var forecastCard = new StackPanel();
        forecastCard.Children.Add(Ui.SectionTitle(Loc.T("المخزون وتوقع النفاد", "Stock cover and forecast")));
        forecastCard.Children.Add(_forecast);

        var body = new StackPanel();
        body.Children.Add(Ui.Card(kpiCard));
        body.Children.Add(Ui.Card(notesCard));
        body.Children.Add(Ui.Card(forecastCard));

        var refresh = Ui.Button(Loc.T("تحديث", "Refresh"), "LineButton", (_, _) => _ = LoadAsync(), 0);
        var top = new Border { Style = (Style)Application.Current.Resources["Card"], Padding = new Thickness(12), Margin = new Thickness(0, 0, 0, 12), Child = refresh, HorizontalAlignment = HorizontalAlignment.Left };
        var root = new DockPanel();
        DockPanel.SetDock(top, Dock.Top);
        root.Children.Add(top);
        DockPanel.SetDock(_status, Dock.Bottom);
        root.Children.Add(_status);
        root.Children.Add(new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = body });
        Content = root;
        Loaded += async (_, _) => await LoadAsync();
    }

    private static string Str(JsonElement e, string name, string fallback = "")
        => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? fallback : fallback;

    private static long Long(JsonElement e, string name)
        => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? (long)Math.Round(v.GetDouble()) : 0;

    private StackPanel Kpi(string label, string value)
    {
        var box = new StackPanel { Margin = new Thickness(0, 0, 30, 10), MinWidth = 120 };
        box.Children.Add(new TextBlock { Text = label, Foreground = Ui.Res("Muted"), FontSize = 12 });
        box.Children.Add(new TextBlock { Text = value, FontSize = 20, FontWeight = FontWeights.SemiBold, FlowDirection = FlowDirection.LeftToRight });
        return box;
    }

    private static string SeverityLabel(string severity) => severity switch
    {
        "critical" => Loc.T("حرج", "Critical"),
        "warn" => Loc.T("تنبيه", "Warning"),
        _ => Loc.T("معلومة", "Info"),
    };

    private static string StatusLabel(string status) => status switch
    {
        "out" => Loc.T("نفد", "Out"),
        "critical" => Loc.T("حرج", "Critical"),
        "soon" => Loc.T("قريباً", "Soon"),
        "slow" => Loc.T("راكد", "Slow"),
        _ => Loc.T("جيد", "Healthy"),
    };

    private async Task LoadAsync()
    {
        _status.Text = Loc.T("جارٍ التحميل...", "Loading...");
        try
        {
            using var doc = JsonDocument.Parse(await _session.Api.GetRawAsync("/api/insights"));
            var root = doc.RootElement;
            _kpis.Children.Clear();
            if (root.TryGetProperty("daily", out var daily))
            {
                var today = daily.TryGetProperty("today", out var t) ? t : default;
                if (today.ValueKind == JsonValueKind.Object)
                {
                    _kpis.Children.Add(Kpi(Loc.T("مبيعات اليوم", "Sales today"), _session.FormatMoney(Long(today, "total"))));
                    _kpis.Children.Add(Kpi(Loc.T("عدد الفواتير", "Invoices"), Long(today, "count").ToString()));
                    _kpis.Children.Add(Kpi(Loc.T("متوسط الفاتورة", "Average basket"), _session.FormatMoney(Long(today, "basket"))));
                    _kpis.Children.Add(Kpi(Loc.T("الربح التقريبي", "Estimated profit"), _session.FormatMoney(Long(today, "profit"))));
                    _kpis.Children.Add(Kpi(Loc.T("المصروفات", "Expenses"), _session.FormatMoney(Long(today, "expenses"))));
                    _kpis.Children.Add(Kpi(Loc.T("المرتجعات", "Refunds"), _session.FormatMoney(Long(today, "refunds"))));
                }
                _kpis.Children.Add(Kpi(Loc.T("أرصدة العملاء", "Customer balances"), _session.FormatMoney(Long(daily, "receivables"))));
            }
            if (root.TryGetProperty("weekly", out var weekly) && weekly.ValueKind == JsonValueKind.Object)
            {
                var text = Loc.T("مبيعات آخر 7 أيام: ", "Last 7 days: ") + _session.FormatMoney(Long(weekly, "total"));
                if (weekly.TryGetProperty("change_pct", out var ch) && ch.ValueKind == JsonValueKind.Number)
                    text += Loc.T($" (التغير {ch.GetDouble():0.#}% عن الأسبوع السابق)", $" ({ch.GetDouble():0.#}% vs previous week)");
                _headline.Text = text;
            }
            else _headline.Text = Loc.T("المركز الذكي", "Smart Center");

            var notes = new List<NoteRow>();
            if (root.TryGetProperty("notifications", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var n in arr.EnumerateArray())
                {
                    if (Str(n, "group") == "daily_summary") continue;
                    var sev = Str(n, "severity", "info");
                    notes.Add(new NoteRow { SeverityText = SeverityLabel(sev), Text = Loc.IsArabic ? Str(n, "ar") : Str(n, "en") });
                }
            }
            _notes.ItemsSource = notes;
            if (notes.Count == 0) _status.Text = Loc.T("لا توجد تنبيهات. كل شيء على ما يرام.", "No alerts. Everything looks fine.");

            var rows = new List<ForecastRow>();
            if (root.TryGetProperty("forecast", out var forecast) && forecast.ValueKind == JsonValueKind.Array)
            {
                foreach (var f in forecast.EnumerateArray())
                {
                    var name = Loc.IsArabic ? Str(f, "name_ar") : (Str(f, "name_en").Length > 0 ? Str(f, "name_en") : Str(f, "name_ar"));
                    string? days = null;
                    if (f.TryGetProperty("days_left", out var dl) && dl.ValueKind == JsonValueKind.Number) days = dl.GetDouble().ToString("0.#");
                    rows.Add(new ForecastRow
                    {
                        Name = name,
                        StockText = Loc.Qty(Long(f, "stock")),
                        DaysText = days ?? "-",
                        StatusText = StatusLabel(Str(f, "status")),
                        SuggestText = Loc.Qty(Long(f, "suggest")),
                    });
                }
            }
            _forecast.ItemsSource = rows.Take(100).ToList();
            if (notes.Count > 0) _status.Text = "";
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }
}
