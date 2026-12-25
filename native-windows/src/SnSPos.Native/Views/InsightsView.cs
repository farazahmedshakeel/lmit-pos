using System.Globalization;
using System.Net.Http;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Smart Center: overview, stock and purchasing, monitoring, reconciliation and the business assistant.</summary>
public sealed class InsightsView : UserControl
{
    private sealed class NoteRow
    {
        public string SeverityText { get; init; } = "";
        public string Text { get; init; } = "";
    }

    private sealed class SuggestionRow
    {
        public string Name { get; init; } = "";
        public string StockText { get; init; } = "";
        public string CoverText { get; init; } = "";
        public string OrderText { get; init; } = "";
        public string OrderBy { get; init; } = "";
        public string CostText { get; init; } = "";
    }

    private sealed class ForecastRow
    {
        public string Name { get; init; } = "";
        public string StockText { get; init; } = "";
        public string DailyText { get; init; } = "";
        public string DaysText { get; init; } = "";
        public string StatusText { get; init; } = "";
    }

    private sealed class ExpiringRow
    {
        public string Name { get; init; } = "";
        public string StockText { get; init; } = "";
        public string Expiry { get; init; } = "";
        public string LeftText { get; init; } = "";
    }

    private sealed class CashierRow
    {
        public string Name { get; init; } = "";
        public string SalesText { get; init; } = "";
        public string TotalText { get; init; } = "";
        public string VoidsText { get; init; } = "";
        public string DiscountText { get; init; } = "";
        public string RefundsText { get; init; } = "";
        public string NightText { get; init; } = "";
    }

    private sealed class ActivityRow
    {
        public string Actor { get; init; } = "";
        public string CountText { get; init; } = "";
        public string Details { get; init; } = "";
    }

    private sealed class ChatEntry
    {
        public string? Question { get; init; }
        public string? Answer { get; init; }
        public List<(string Label, string Value)> Rows { get; init; } = new();
    }

    private readonly AppSession _session;
    private readonly WrapPanel _tabs = new() { Margin = new Thickness(0, 0, 0, 10) };
    private readonly StackPanel _content = new();
    private readonly TextBlock _status = Ui.Status();
    private readonly List<Button> _tabButtons = new();
    private readonly List<ChatEntry> _chat = new();
    private JsonElement _data;
    private JsonDocument? _doc;
    private string _activeTab = "overview";
    private bool _busy;
    private StackPanel? _chatPanel;
    private ScrollViewer? _chatScroll;
    private TextBox? _askBox;

    private bool CanCloseRegister => string.Equals(_session.State.User?.Role, "owner", StringComparison.OrdinalIgnoreCase)
        || (_session.State.User?.Permissions.Contains("register.close") ?? false);

    public InsightsView(AppSession session)
    {
        _session = session;
        FlowDirection = Loc.Direction;

        var refresh = Ui.Button(Loc.T("تحديث", "Refresh"), "LineButton", (_, _) => _ = LoadAsync(true), 8);
        var printDaily = Ui.Button(Loc.T("طباعة تقرير الإغلاق", "Print closing report"), "PrimaryButton", (_, _) => PrintClosingReport(), 0);
        var actions = new WrapPanel { HorizontalAlignment = HorizontalAlignment.Left };
        actions.Children.Add(refresh);
        actions.Children.Add(printDaily);

        var body = new StackPanel();
        body.Children.Add(_tabs);
        body.Children.Add(_content);
        body.Children.Add(_status);
        var root = new DockPanel();
        var header = Ui.PageHeader(Loc.T("مركز الذكاء", "Smart Center"), Loc.T("تحليلات المخزون والرقابة والمطابقة والمساعد الذكي.", "Stock analytics, monitoring, reconciliation and the assistant."), actions);
        DockPanel.SetDock(header, Dock.Top);
        root.Children.Add(header);
        root.Children.Add(new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = body });
        Content = root;
        Loaded += async (_, _) => await LoadAsync(false);
    }

    public void ShowTabForTest(string tab)
    {
        _activeTab = tab;
        BuildTabs();
        RenderTab();
    }

    // ---------- helpers ----------

    private static string Str(JsonElement e, string name, string fallback = "")
        => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? fallback : fallback;

    private static long Long(JsonElement e, string name)
        => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? (long)Math.Round(v.GetDouble()) : 0;

    private static double? Dbl(JsonElement e, string name)
        => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : null;

    private static bool Has(JsonElement e, string name) => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out _);

    private static IEnumerable<JsonElement> Array(JsonElement e, string name)
        => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Array ? v.EnumerateArray() : Enumerable.Empty<JsonElement>();

    private string NameOf(JsonElement e)
        => Loc.IsArabic ? Str(e, "name_ar", Str(e, "name_en")) : (Str(e, "name_en").Length > 0 ? Str(e, "name_en") : Str(e, "name_ar"));

    private string Money(long halalas) => _session.FormatMoney(halalas);

    private static string Pct(double? value) => value is null ? "" : $"{(value >= 0 ? "+" : "")}{value.Value.ToString("0.#", CultureInfo.InvariantCulture)}%";

    private static string HourText(double? hour) => hour is null ? "-" : $"{(int)hour.Value:00}:00";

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

    private static string ActionLabel(string action) => action switch
    {
        "sale.void" => Loc.T("إلغاء فاتورة", "Voided sale"),
        "sale.return" => Loc.T("مرتجع", "Refund"),
        "sale.price_override" => Loc.T("تعديل سعر", "Price override"),
        "stock.adjust" => Loc.T("تعديل مخزون", "Stock adjustment"),
        "product.delete" => Loc.T("حذف منتج", "Deleted product"),
        "expense.delete" => Loc.T("حذف مصروف", "Deleted expense"),
        "register.reopen" => Loc.T("إعادة فتح الصندوق", "Reopened register"),
        "product.archive" => Loc.T("أرشفة منتج", "Archived product"),
        _ => action,
    };

    private static Border Chip(string text, string brushKey) => new()
    {
        CornerRadius = new CornerRadius(8), Padding = new Thickness(8, 2, 8, 2), Margin = new Thickness(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center,
        Background = (Brush)Application.Current.Resources[brushKey],
        Child = new TextBlock { Text = text, FontSize = 11.5, Foreground = Brushes.White },
    };

    private static Border ChipSoft(string text) => new()
    {
        CornerRadius = new CornerRadius(8), Padding = new Thickness(8, 2, 8, 2), Margin = new Thickness(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center,
        Background = (Brush)Application.Current.Resources["Cream200"],
        Child = new TextBlock { Text = text, FontSize = 11.5, Foreground = (Brush)Application.Current.Resources["Ink"] },
    };

    private static string SeverityBrush(string sev) => sev == "critical" ? "Danger" : sev == "warn" ? "Brass500" : "Forest700";

    private static string StatusBrush(string status) => status is "out" or "critical" ? "Danger" : status == "soon" ? "Brass500" : "Forest700";

    private FrameworkElement Kpi(string label, string value, string extra = "")
    {
        var box = new Border
        {
            Background = (Brush)Application.Current.Resources["Cream50"], CornerRadius = new CornerRadius(8),
            Padding = new Thickness(14, 10, 14, 10), Margin = new Thickness(0, 0, 10, 10), MinWidth = 150,
        };
        var stack = new StackPanel();
        stack.Children.Add(new TextBlock { Text = label, Foreground = Ui.Res("Muted"), FontSize = 12 });
        stack.Children.Add(new TextBlock { Text = value, FontSize = 20, FontWeight = FontWeights.SemiBold, FlowDirection = FlowDirection.LeftToRight, HorizontalAlignment = HorizontalAlignment.Left });
        if (!string.IsNullOrWhiteSpace(extra)) stack.Children.Add(new TextBlock { Text = extra, Foreground = Ui.Res("Muted"), FontSize = 11.5, TextWrapping = TextWrapping.Wrap });
        box.Child = stack;
        return box;
    }

    private static Border Card(StackPanel inner) => Ui.Card(inner);

    private static DataGrid Table(double height, params (string Header, string Binding, double Star, double? Width)[] cols)
    {
        var g = new DataGrid { Height = height, AutoGenerateColumns = false, IsReadOnly = true, CanUserAddRows = false, HeadersVisibility = DataGridHeadersVisibility.Column };
        foreach (var (header, binding, star, width) in cols) Ui.Col(g, header, binding, star, width);
        return g;
    }

    private static double GridHeight(int rows, int max = 320) => Math.Min(max, 40 + Math.Max(1, rows) * 26.0);

    // ---------- load and tabs ----------

    private async Task LoadAsync(bool force)
    {
        if (_busy) return;
        _busy = true;
        _status.Text = Loc.T("جارٍ التحميل...", "Loading...");
        _status.Foreground = Ui.Res("Muted");
        try
        {
            var raw = await _session.Api.GetRawAsync("/api/insights");
            _doc?.Dispose();
            _doc = JsonDocument.Parse(raw);
            _data = _doc.RootElement.Clone();
            BuildTabs();
            RenderTab();
            _status.Text = "";
        }
        catch (Exception ex) { _status.Text = ex.Message; _status.Foreground = Ui.Res("Danger"); }
        finally { _busy = false; }
        _ = force;
    }

    private void BuildTabs()
    {
        _tabs.Children.Clear();
        _tabButtons.Clear();
        if (_data.ValueKind != JsonValueKind.Object) return;
        var stockCount = Array(_data, "low_stock").Count() + Array(_data, "expiring").Count();
        var monitorCount = Array(_data, "alerts").Count();
        var defs = new (string Key, string Label, int Badge)[]
        {
            ("overview", Loc.T("نظرة عامة", "Overview"), 0),
            ("stock", Loc.T("المخزون والشراء", "Stock and purchasing"), stockCount),
            ("monitor", Loc.T("الرقابة", "Monitoring"), monitorCount),
            ("reconcile", Loc.T("المطابقة", "Reconciliation"), 0),
            ("ask", Loc.T("اسأل المساعد", "Ask"), 0),
        };
        foreach (var (key, label, badge) in defs)
        {
            var selected = key == _activeTab;
            var b = new Button
            {
                Content = label + (badge > 0 ? $"  ({badge})" : ""),
                Style = (Style)Application.Current.Resources[selected ? "TabActiveButton" : "TabButton"],
                Margin = new Thickness(0, 0, 4, 8),
                Padding = new Thickness(14, 8, 14, 8),
                MinHeight = 38,
                Tag = key,
            };
            b.Click += (_, _) => { _activeTab = key; BuildTabs(); RenderTab(); };
            _tabButtons.Add(b);
            _tabs.Children.Add(b);
        }
    }

    private void RenderTab()
    {
        _content.Children.Clear();
        if (_data.ValueKind != JsonValueKind.Object) return;
        try
        {
            switch (_activeTab)
            {
                case "stock": BuildStock(); break;
                case "monitor": BuildMonitor(); break;
                case "reconcile": BuildReconcile(); break;
                case "ask": BuildAsk(); break;
                default: BuildOverview(); break;
            }
        }
        catch (Exception ex)
        {
            _content.Children.Add(new TextBlock { Text = ex.Message, Foreground = Ui.Res("Danger"), TextWrapping = TextWrapping.Wrap });
        }
    }

    // ---------- overview ----------

    private void BuildOverview()
    {
        var daily = _data.TryGetProperty("daily", out var d) ? d : default;
        var today = daily.ValueKind == JsonValueKind.Object && daily.TryGetProperty("today", out var t) ? t : default;
        var yesterday = daily.ValueKind == JsonValueKind.Object && daily.TryGetProperty("yesterday", out var y) ? y : default;
        var weekly = _data.TryGetProperty("weekly", out var w) ? w : default;

        var kpiWrap = new WrapPanel();
        if (today.ValueKind == JsonValueKind.Object)
        {
            kpiWrap.Children.Add(Kpi(Loc.T("مبيعات اليوم", "Sales today"), Money(Long(today, "total")), Pct(Dbl(daily, "change_pct"))));
            kpiWrap.Children.Add(Kpi(Loc.T("عدد الفواتير", "Invoices"), Long(today, "count").ToString(), Loc.T("متوسط ", "avg ") + Money(Long(today, "basket"))));
            kpiWrap.Children.Add(Kpi(Loc.T("الربح التقريبي", "Estimated profit"), Money(Long(today, "profit")), Loc.T("أمس ", "yesterday ") + Money(Long(yesterday, "profit"))));
            kpiWrap.Children.Add(Kpi(Loc.T("المصروفات", "Expenses"), Money(Long(today, "expenses"))));
            kpiWrap.Children.Add(Kpi(Loc.T("المرتجعات", "Refunds"), Money(Long(today, "refunds")), Long(today, "refund_count") + Loc.T(" عملية", " items")));
            kpiWrap.Children.Add(Kpi(Loc.T("أرصدة العملاء", "Customer balances"), Money(Long(daily, "receivables"))));
        }
        var head = new StackPanel();
        head.Children.Add(kpiWrap);
        if (weekly.ValueKind == JsonValueKind.Object)
        {
            var text = Loc.T("مبيعات آخر 7 أيام: ", "Last 7 days: ") + Money(Long(weekly, "total"));
            if (Dbl(weekly, "change_pct") is double ch) text += Loc.T($" (التغير {ch:0.#}% عن الأسبوع السابق)", $" ({ch:0.#}% vs previous week)");
            head.Children.Add(new TextBlock { Text = text, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 2, 0, 0), TextWrapping = TextWrapping.Wrap });
        }
        _content.Children.Add(Card(head));

        // Needs your attention
        var notes = new List<NoteRow>();
        foreach (var n in Array(_data, "notifications"))
        {
            if (Str(n, "group") == "daily_summary") continue;
            notes.Add(new NoteRow { SeverityText = SeverityLabel(Str(n, "severity", "info")), Text = Loc.IsArabic ? Str(n, "ar") : Str(n, "en") });
        }
        var attention = new StackPanel();
        attention.Children.Add(Ui.SectionTitle(Loc.T("يحتاج انتباهك", "Needs your attention")));
        if (notes.Count == 0) attention.Children.Add(new TextBlock { Text = Loc.T("لا توجد تنبيهات. كل شيء على ما يرام.", "No alerts. Everything looks fine."), Foreground = Ui.Res("Muted") });
        else
        {
            var listGrid = Table(GridHeight(Math.Min(12, notes.Count)), (Loc.T("الأهمية", "Severity"), nameof(NoteRow.SeverityText), 0.4, 90), (Loc.T("التنبيه", "Alert"), nameof(NoteRow.Text), 3, null));
            listGrid.ItemsSource = notes.Take(12).ToList();
            attention.Children.Add(listGrid);
        }
        _content.Children.Add(Card(attention));

        // Top items today
        var topPanel = new StackPanel();
        topPanel.Children.Add(Ui.SectionTitle(Loc.T("أبرز الأصناف اليوم", "Top items today")));
        var topRows = Array(daily, "top").Select((p) => new TopItem
        {
            Name = NameOf(p),
            Qty = Dbl(p, "qty") ?? 0,
            Total = Long(p, "total"),
        }).ToList();
        if (topRows.Count == 0) topPanel.Children.Add(new TextBlock { Text = Loc.T("لا توجد مبيعات اليوم.", "No sales today."), Foreground = Ui.Res("Muted") });
        else
        {
            var top = Table(GridHeight(topRows.Count), (Loc.T("الصنف", "Item"), nameof(TopItem.Name), 2, null), (Loc.T("الكمية", "Qty"), nameof(TopItem.QtyText), 0.6, 80), (Loc.T("الإجمالي", "Total"), nameof(TopItem.TotalText), 0.8, 110));
            top.ItemsSource = topRows;
            topPanel.Children.Add(top);
        }
        topPanel.Children.Add(new TextBlock { Text = Loc.T("أكثر ساعة ازدحاماً: ", "Busiest hour: ") + HourText(Dbl(daily, "busiest_hour")), Foreground = Ui.Res("Muted"), Margin = new Thickness(0, 6, 0, 0) });
        _content.Children.Add(Card(topPanel));

        // Last 7 days
        var weekPanel = new StackPanel();
        weekPanel.Children.Add(Ui.SectionTitle(Loc.T("آخر 7 أيام", "Last 7 days")));
        var weekKpis = new WrapPanel();
        if (weekly.ValueKind == JsonValueKind.Object)
        {
            weekKpis.Children.Add(Kpi(Loc.T("المبيعات", "Sales"), Money(Long(weekly, "total")), Pct(Dbl(weekly, "change_pct"))));
            weekKpis.Children.Add(Kpi(Loc.T("الفواتير", "Invoices"), Long(weekly, "count").ToString()));
            weekKpis.Children.Add(Kpi(Loc.T("الربح التقريبي", "Estimated profit"), Money(Long(weekly, "profit"))));
        }
        weekPanel.Children.Add(weekKpis);
        _content.Children.Add(Card(weekPanel));
    }

    // ---------- stock and purchasing ----------

    private void BuildStock()
    {
        var auto = _data.TryGetProperty("automation", out var a) && a.TryGetProperty("purchase_suggestions", out var ps) ? ps : default;
        var suggestions = Array(_data, "suggestions").ToList();

        var head = new StackPanel();
        var headRow = new DockPanel { Margin = new Thickness(0, 0, 0, 6) };
        var buttons = new WrapPanel { HorizontalAlignment = HorizontalAlignment.Right };
        var copy = Ui.Button(Loc.T("نسخ قائمة الطلب", "Copy order list"), "LineButton", (_, _) => CopyOrder(suggestions), 6);
        copy.IsEnabled = suggestions.Count > 0;
        var print = Ui.Button(Loc.T("طباعة", "Print"), "LineButton", (_, _) => PrintOrder(suggestions), 0);
        print.IsEnabled = suggestions.Count > 0;
        buttons.Children.Add(copy);
        buttons.Children.Add(print);
        DockPanel.SetDock(buttons, Dock.Right);
        headRow.Children.Add(buttons);
        headRow.Children.Add(new TextBlock { Text = Loc.T("اقتراحات الشراء", "Purchase suggestions"), FontSize = 16, FontWeight = FontWeights.Bold, VerticalAlignment = VerticalAlignment.Center });
        head.Children.Add(headRow);
        var cover = auto.ValueKind == JsonValueKind.Object ? (Dbl(auto, "cover_days")?.ToString("0.#") ?? "14") : "14";
        head.Children.Add(new TextBlock
        {
            Text = Loc.T($"الكمية المقترحة تغطي {cover} يوماً من المبيعات المتوقعة. الإجمالي التقديري: ", $"Quantities cover {cover} days of forecast sales. Estimated total: ") + Money(Long(_data, "suggestions_total")),
            Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap,
        });
        _content.Children.Add(Card(head));

        var bySupplier = suggestions.GroupBy((f) => { var s = Str(f, "supplier"); return string.IsNullOrWhiteSpace(s) ? Loc.T("بدون مورد محدد", "No supplier on record") : s; });
        if (suggestions.Count == 0) _content.Children.Add(Card(new StackPanel { Children = { new TextBlock { Text = Loc.T("المخزون كافٍ ولا توجد اقتراحات.", "Stock is sufficient. No suggestions."), Foreground = Ui.Res("Muted") } } }));
        foreach (var group in bySupplier)
        {
            var panel = new StackPanel();
            var rowHead = new DockPanel { Margin = new Thickness(0, 0, 0, 6) };
            var total = group.Sum((f) => (double)(Dbl(f, "suggest") ?? 0) * (Dbl(f, "unit_cost") ?? 0));
            var totalText = new TextBlock { Text = Money((long)Math.Round(total)), FontWeight = FontWeights.SemiBold, FlowDirection = FlowDirection.LeftToRight };
            DockPanel.SetDock(totalText, Dock.Right);
            rowHead.Children.Add(totalText);
            rowHead.Children.Add(new TextBlock { Text = group.Key, FontSize = 15, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap });
            panel.Children.Add(rowHead);
            var rows = group.Select((f) =>
            {
                var suggest = Dbl(f, "suggest") ?? 0;
                var cost = Dbl(f, "unit_cost") ?? 0;
                return new SuggestionRow
                {
                    Name = NameOf(f),
                    StockText = Loc.Qty(Dbl(f, "stock") ?? 0),
                    CoverText = Dbl(f, "days_left") is double dl ? Loc.T($"{dl:0.#} يوم", $"{dl:0.#} d") : "-",
                    OrderText = Loc.Qty(suggest),
                    OrderBy = Str(f, "reorder_on", "-"),
                    CostText = Money((long)Math.Round(suggest * cost)),
                };
            }).ToList();
            var grid = Table(GridHeight(rows.Count), (Loc.T("الصنف", "Item"), nameof(SuggestionRow.Name), 1.8, null),
                (Loc.T("المخزون", "Stock"), nameof(SuggestionRow.StockText), 0.5, 70), (Loc.T("يكفي", "Cover"), nameof(SuggestionRow.CoverText), 0.6, 80),
                (Loc.T("اطلب", "Order"), nameof(SuggestionRow.OrderText), 0.5, 70), (Loc.T("موعد الطلب", "Order by"), nameof(SuggestionRow.OrderBy), 0.7, 95),
                (Loc.T("التكلفة", "Cost"), nameof(SuggestionRow.CostText), 0.7, 95));
            grid.ItemsSource = rows;
            panel.Children.Add(grid);
            _content.Children.Add(Card(panel));
        }

        // Stock forecast
        var forecastRows = Array(_data, "forecast").Take(80).Select((f) => new ForecastRow
        {
            Name = NameOf(f),
            StockText = Loc.Qty(Dbl(f, "stock") ?? 0),
            DailyText = (Dbl(f, "avg_daily") ?? 0).ToString("0.##", CultureInfo.InvariantCulture),
            DaysText = Dbl(f, "days_left") is double dl ? dl.ToString("0.#", CultureInfo.InvariantCulture) : "-",
            StatusText = StatusLabel(Str(f, "status")),
        }).ToList();
        var forecast = new StackPanel();
        forecast.Children.Add(Ui.SectionTitle(Loc.T("توقع المخزون", "Stock forecast")));
        if (forecastRows.Count == 0) forecast.Children.Add(new TextBlock { Text = Loc.T("لا توجد بيانات.", "No data."), Foreground = Ui.Res("Muted") });
        else
        {
            var fg = Table(GridHeight(forecastRows.Count, 340), (Loc.T("الصنف", "Item"), nameof(ForecastRow.Name), 2, null), (Loc.T("المخزون", "Stock"), nameof(ForecastRow.StockText), 0.6, 80),
                (Loc.T("البيع اليومي", "Daily sales"), nameof(ForecastRow.DailyText), 0.7, 95), (Loc.T("يكفي (أيام)", "Days left"), nameof(ForecastRow.DaysText), 0.7, 90),
                (Loc.T("الحالة", "Status"), nameof(ForecastRow.StatusText), 0.7, 90));
            fg.ItemsSource = forecastRows;
            forecast.Children.Add(fg);
        }
        _content.Children.Add(Card(forecast));

        // Expiring soon
        var expRows = Array(_data, "expiring").Select((e) =>
        {
            var expired = e.TryGetProperty("expired", out var ex) && ex.ValueKind == JsonValueKind.True;
            var days = Dbl(e, "days");
            return new ExpiringRow
            {
                Name = NameOf(e),
                StockText = Loc.Qty(Dbl(e, "stock") ?? 0),
                Expiry = Str(e, "expiry", "-"),
                LeftText = expired ? Loc.T("منتهي", "Expired") : (days is double d ? Loc.T($"{d:0} يوم", $"{d:0} d") : "-"),
            };
        }).ToList();
        var exp = new StackPanel();
        exp.Children.Add(Ui.SectionTitle(Loc.T("قريبة الانتهاء", "Expiring soon")));
        if (expRows.Count == 0) exp.Children.Add(new TextBlock { Text = Loc.T("لا توجد أصناف قريبة الانتهاء.", "Nothing is close to expiry."), Foreground = Ui.Res("Muted") });
        else
        {
            var eg = Table(GridHeight(expRows.Count, 280), (Loc.T("الصنف", "Item"), nameof(ExpiringRow.Name), 2, null), (Loc.T("الكمية", "Qty"), nameof(ExpiringRow.StockText), 0.6, 80),
                (Loc.T("تاريخ الانتهاء", "Expiry"), nameof(ExpiringRow.Expiry), 0.9, 110), (Loc.T("المتبقي", "Left"), nameof(ExpiringRow.LeftText), 0.8, 100));
            eg.ItemsSource = expRows;
            exp.Children.Add(eg);
        }
        _content.Children.Add(Card(exp));
    }

    private string OrderText(IEnumerable<JsonElement> suggestions)
        => string.Join("\n", suggestions.Select((f) =>
        {
            var sup = Str(f, "supplier");
            return $"{NameOf(f)}: {Loc.Qty(Dbl(f, "suggest") ?? 0)}{(string.IsNullOrWhiteSpace(sup) ? "" : $" ({sup})")}";
        }));

    private void CopyOrder(List<JsonElement> suggestions)
    {
        try
        {
            Clipboard.SetText(OrderText(suggestions));
            _status.Text = Loc.T("تم نسخ القائمة.", "List copied.");
            _status.Foreground = Ui.Res("Ok");
        }
        catch (Exception ex) { _status.Text = ex.Message; _status.Foreground = Ui.Res("Danger"); }
    }

    private void PrintOrder(List<JsonElement> suggestions)
    {
        var rows = suggestions.Select((f) => new[] { NameOf(f), Loc.Qty(Dbl(f, "suggest") ?? 0), Str(f, "supplier") }).ToList();
        PrintService.PrintTable(Window.GetWindow(this) ?? Application.Current.MainWindow, Loc.T("طلب شراء مقترح", "Suggested purchase order"),
            DateTime.Today.ToString("yyyy-MM-dd"), new[] { Loc.T("الصنف", "Item"), Loc.T("اطلب", "Order"), Loc.T("المورد", "Supplier") }, rows, _session.Settings);
    }

    // ---------- monitoring ----------

    private void BuildMonitor()
    {
        var alerts = Array(_data, "alerts").Select((a) => new NoteRow { SeverityText = SeverityLabel(Str(a, "severity", "info")), Text = Loc.IsArabic ? Str(a, "ar") : Str(a, "en") }).ToList();
        var alertPanel = new StackPanel();
        alertPanel.Children.Add(Ui.SectionTitle(Loc.T("تنبيهات غير معتادة", "Unusual activity")));
        if (alerts.Count == 0) alertPanel.Children.Add(new TextBlock { Text = Loc.T("لا توجد عمليات غير معتادة خلال 7 أيام.", "No unusual activity in the last 7 days."), Foreground = Ui.Res("Muted") });
        else
        {
            var ag = Table(GridHeight(alerts.Count), (Loc.T("الأهمية", "Severity"), nameof(NoteRow.SeverityText), 0.4, 90), (Loc.T("التنبيه", "Alert"), nameof(NoteRow.Text), 3, null));
            ag.ItemsSource = alerts;
            alertPanel.Children.Add(ag);
        }
        _content.Children.Add(Card(alertPanel));

        var monitoring = _data.TryGetProperty("monitoring", out var m) ? m : default;
        var cashiers = Array(monitoring, "cashiers").Select((c) => new CashierRow
        {
            Name = Str(c, "name", "-"),
            SalesText = Long(c, "sales").ToString(),
            TotalText = Money(Long(c, "total")),
            VoidsText = Long(c, "voids").ToString(),
            DiscountText = (Dbl(c, "discount_pct") ?? 0).ToString("0.#", CultureInfo.InvariantCulture),
            RefundsText = Long(c, "refunds").ToString(),
            NightText = Long(c, "night").ToString(),
        }).ToList();
        var cashierPanel = new StackPanel();
        cashierPanel.Children.Add(Ui.SectionTitle(Loc.T("أداء الكاشير (7 أيام)", "Cashier performance (7 days)")));
        if (cashiers.Count == 0) cashierPanel.Children.Add(new TextBlock { Text = Loc.T("لا توجد بيانات.", "No data."), Foreground = Ui.Res("Muted") });
        else
        {
            var cg = Table(GridHeight(cashiers.Count), (Loc.T("الموظف", "Employee"), nameof(CashierRow.Name), 1.4, null), (Loc.T("الفواتير", "Sales"), nameof(CashierRow.SalesText), 0.6, 70),
                (Loc.T("الإجمالي", "Total"), nameof(CashierRow.TotalText), 0.9, 110), (Loc.T("ملغاة", "Voids"), nameof(CashierRow.VoidsText), 0.5, 65),
                (Loc.T("الخصم %", "Discount %"), nameof(CashierRow.DiscountText), 0.6, 80), (Loc.T("المرتجعات", "Refunds"), nameof(CashierRow.RefundsText), 0.6, 80),
                (Loc.T("ليلاً", "Night"), nameof(CashierRow.NightText), 0.5, 60));
            cg.ItemsSource = cashiers;
            cashierPanel.Children.Add(cg);
        }
        _content.Children.Add(Card(cashierPanel));

        var activity = Array(monitoring, "activity").Select((a) =>
        {
            var details = new List<string>();
            foreach (var x in Array(a, "actions")) details.Add($"{ActionLabel(Str(x, "action"))}: {Long(x, "n")}");
            return new ActivityRow { Actor = Str(a, "actor", "-"), CountText = Long(a, "n").ToString(), Details = string.Join(Loc.T(" ، ", ", "), details) };
        }).ToList();
        var actPanel = new StackPanel();
        actPanel.Children.Add(Ui.SectionTitle(Loc.T("العمليات الحساسة (7 أيام)", "Sensitive actions (7 days)")));
        if (activity.Count == 0) actPanel.Children.Add(new TextBlock { Text = Loc.T("لا توجد عمليات حساسة.", "No sensitive actions."), Foreground = Ui.Res("Muted") });
        else
        {
            var sg = Table(GridHeight(activity.Count), (Loc.T("الموظف", "Employee"), nameof(ActivityRow.Actor), 1, null), (Loc.T("العمليات", "Actions"), nameof(ActivityRow.CountText), 0.5, 80), (Loc.T("التفاصيل", "Details"), nameof(ActivityRow.Details), 3, null));
            sg.ItemsSource = activity;
            actPanel.Children.Add(sg);
        }
        _content.Children.Add(Card(actPanel));
    }

    // ---------- reconciliation ----------

    private void BuildReconcile()
    {
        var panel = new StackPanel();
        panel.Children.Add(Ui.SectionTitle(Loc.T("مطابقة النقد والشبكة والمبيعات", "Cash, card and sales reconciliation")));
        panel.Children.Add(new TextBlock
        {
            Text = Loc.T("أدخل مبلغ تسوية الشبكة الذي وصل للبنك لكل يوم وسيحسب النظام الفرق تلقائياً. فرق الصندوق يأتي من إغلاق الصندوق.",
                "Enter the card settlement your bank paid out for each day and the difference is calculated automatically. Register differences come from closing the register."),
            Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 10),
        });
        var rows = Array(_data, "reconcile").Select((r, i) => (r, i)).Where((x) => x.i == 0 || Long(x.r, "sales") != 0 || Long(x.r, "sessions") != 0 || Has(x.r, "settled") && x.r.GetProperty("settled").ValueKind == JsonValueKind.Number).Select((x) => x.r).ToList();
        var grid = new Grid { Margin = new Thickness(0, 0, 0, 4) };
        string[] headers =
        {
            Loc.T("اليوم", "Day"), Loc.T("المبيعات", "Sales"), Loc.T("نقد", "Cash"), Loc.T("شبكة وتحويل", "Card and transfer"),
            Loc.T("آجل", "Credit"), Loc.T("المرتجعات", "Refunds"), Loc.T("فرق الصندوق", "Register diff"), Loc.T("تسوية البنك", "Bank settlement"), Loc.T("الفرق", "Gap"),
        };
        for (var c = 0; c < headers.Length; c++)
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(c == 0 ? 1.0 : c == 7 ? 1.1 : 0.95, GridUnitType.Star) });
        var r = 0;
        for (var c = 0; c < headers.Length; c++)
        {
            var h = new TextBlock { Text = headers[c], FontWeight = FontWeights.SemiBold, Foreground = Ui.Res("Muted"), FontSize = 12, Margin = new Thickness(4, 0, 4, 6), TextWrapping = TextWrapping.Wrap };
            Grid.SetRow(h, r); Grid.SetColumn(h, c); grid.Children.Add(h);
        }
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        r = 1;
        foreach (var row in rows)
        {
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            var day = Str(row, "day");
            var sessions = Long(row, "sessions");
            var difference = Long(row, "difference");
            var settled = Has(row, "settled") && row.GetProperty("settled").ValueKind == JsonValueKind.Number ? Long(row, "settled") : (long?)null;
            var gap = Has(row, "card_gap") && row.GetProperty("card_gap").ValueKind == JsonValueKind.Number ? Long(row, "card_gap") : (long?)null;
            var cardExpected = Long(row, "card_expected");
            AddCell(grid, r, 0, day, bold: true);
            AddCell(grid, r, 1, Money(Long(row, "sales")));
            AddCell(grid, r, 2, Money(Long(row, "cash")));
            AddCell(grid, r, 3, Money(Long(row, "card") + Long(row, "transfer")));
            AddCell(grid, r, 4, Money(Long(row, "credit")));
            AddCell(grid, r, 5, Money(Long(row, "refunds_cash") + Long(row, "refunds_card")));
            AddCell(grid, r, 6, sessions > 0 ? (difference < 0 ? "-" : "") + Money(Math.Abs(difference)) : "-", danger: sessions > 0 && difference != 0);
            var box = new TextBox
            {
                Text = settled is long s ? (s / 100.0).ToString("0.00", CultureInfo.InvariantCulture) : "",
                FlowDirection = FlowDirection.LeftToRight, IsEnabled = CanCloseRegister, Margin = new Thickness(4, 2, 4, 2),
                ToolTip = (cardExpected / 100.0).ToString("0.00", CultureInfo.InvariantCulture),
            };
            var dayKey = day;
            async Task SaveAsync()
            {
                if (!Ui.TryMoney(box.Text, out var amount)) { _status.Text = Loc.T("اكتب مبلغاً صحيحاً.", "Enter a valid amount."); _status.Foreground = Ui.Res("Danger"); return; }
                try
                {
                    await _session.Api.PutAsync<JsonElement>("/api/settlements", new { day = dayKey, amount });
                    await LoadAsync(true);
                    _status.Text = Loc.T("تم حفظ تسوية البنك.", "Bank settlement saved.");
                    _status.Foreground = Ui.Res("Ok");
                }
                catch (Exception ex) { _status.Text = ex.Message; _status.Foreground = Ui.Res("Danger"); }
            }
            box.LostFocus += async (_, _) => { if (uiHasChanged(box, settled)) await SaveAsync(); };
            box.KeyDown += async (_, e) => { if (e.Key == Key.Enter) await SaveAsync(); };
            Grid.SetRow(box, r); Grid.SetColumn(box, 7); grid.Children.Add(box);
            AddCell(grid, r, 8, gap is long g ? (g < 0 ? "-" : "") + Money(Math.Abs(g)) : "-", danger: gap is long gv && Math.Abs(gv) >= 100, good: gap is long gv2 && Math.Abs(gv2) < 100);
            r++;
        }
        panel.Children.Add(grid);
        panel.Children.Add(new TextBlock { Text = Loc.T("الفرق = تسوية البنك − (الشبكة والتحويل − مرتجعات الشبكة).", "Gap = bank settlement − (card and transfer − card refunds)."), Foreground = Ui.Res("Muted"), FontSize = 12, Margin = new Thickness(0, 6, 0, 0) });
        _content.Children.Add(Card(panel));

        static bool uiHasChanged(TextBox box, long? current)
        {
            var text = box.Text.Trim().Replace(',', '.');
            var parsed = double.TryParse(text, NumberStyles.Number, CultureInfo.InvariantCulture, out var v) ? (long)Math.Round(v * 100, MidpointRounding.AwayFromZero) : (long?)null;
            if (current is long cur)
            {
                var curText = (cur / 100.0).ToString("0.00", CultureInfo.InvariantCulture);
                return !string.Equals(text, curText, StringComparison.Ordinal);
            }
            return !string.IsNullOrWhiteSpace(text) && parsed != 0;
        }
    }

    private static void AddCell(Grid grid, int row, int col, string text, bool bold = false, bool danger = false, bool good = false)
    {
        var block = new TextBlock
        {
            Text = text, Margin = new Thickness(4, 4, 4, 4), FontSize = 12.5, TextWrapping = TextWrapping.Wrap,
            FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal,
            FlowDirection = FlowDirection.LeftToRight,
            HorizontalAlignment = HorizontalAlignment.Left,
        };
        if (danger) block.Foreground = Ui.Res("Danger");
        else if (good) block.Foreground = Ui.Res("Ok");
        Grid.SetRow(block, row); Grid.SetColumn(block, col);
        grid.Children.Add(block);
    }

    // ---------- assistant ----------

    private void BuildAsk()
    {
        var panel = new StackPanel();
        panel.Children.Add(Ui.SectionTitle(Loc.T("اسأل عن أداء متجرك", "Ask about your business")));
        panel.Children.Add(new TextBlock { Text = Loc.T("الأسئلة تُجاب من بيانات متجرك الفعلية فقط.", "Answers come only from your store's actual records."), Foreground = Ui.Res("Muted"), Margin = new Thickness(0, 0, 0, 8) });

        _chatPanel = new StackPanel { Margin = new Thickness(0, 0, 0, 8) };
        _chatScroll = new ScrollViewer { Height = 320, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = _chatPanel, Background = (Brush)Application.Current.Resources["Cream50"], Padding = new Thickness(6) };
        panel.Children.Add(_chatScroll);
        RenderChat();

        var samples = new WrapPanel { Margin = new Thickness(0, 8, 0, 8) };
        var sampleQuestions = new[]
        {
            Loc.T("كم مبيعات اليوم؟", "What are today's sales?"),
            Loc.T("ما الربح هذا الأسبوع؟", "What was the profit this week?"),
            Loc.T("ما أكثر المنتجات مبيعاً هذا الشهر؟", "Best selling products this month?"),
            Loc.T("ما الأصناف الناقصة؟", "Which products are running out?"),
            Loc.T("من عليه دين؟", "Who owes money?"),
            Loc.T("كم المصروفات هذا الأسبوع؟", "What were expenses this week?"),
        };
        foreach (var q in sampleQuestions)
        {
            var question = q;
            var qb = Ui.Button(question, "LineButton", (_, _) => _ = AskAsync(question), 0);
            qb.Margin = new Thickness(0, 0, 6, 6);
            samples.Children.Add(qb);
        }
        panel.Children.Add(samples);

        var form = new DockPanel { Margin = new Thickness(0, 4, 0, 0) };
        var askButton = Ui.Button(Loc.T("اسأل", "Ask"), "PrimaryButton", (_, _) => _ = AskAsync(_askBox?.Text ?? ""), 0);
        DockPanel.SetDock(askButton, Dock.Right);
        form.Children.Add(askButton);
        _askBox = new TextBox { Margin = new Thickness(0, 0, 8, 0) };
        _askBox.KeyDown += (_, e) => { if (e.Key == Key.Enter) { _ = AskAsync(_askBox.Text); } };
        form.Children.Add(_askBox);
        panel.Children.Add(form);
        _content.Children.Add(Card(panel));
    }

    private void RenderChat()
    {
        if (_chatPanel is null) return;
        _chatPanel.Children.Clear();
        if (_chat.Count == 0)
        {
            _chatPanel.Children.Add(new TextBlock { Text = Loc.T("اختر سؤالاً أو اكتب سؤالك.", "Pick a question or type your own."), Foreground = Ui.Res("Muted"), Margin = new Thickness(4) });
            return;
        }
        foreach (var entry in _chat)
        {
            if (entry.Question is not null)
            {
                _chatPanel.Children.Add(new Border
                {
                    Background = (Brush)Application.Current.Resources["Forest700"], CornerRadius = new CornerRadius(8), Padding = new Thickness(10, 6, 10, 6),
                    Margin = new Thickness(40, 0, 0, 6), HorizontalAlignment = HorizontalAlignment.Right,
                    Child = new TextBlock { Text = entry.Question, Foreground = Brushes.White, TextWrapping = TextWrapping.Wrap },
                });
            }
            else
            {
                var stack = new StackPanel();
                stack.Children.Add(new TextBlock { Text = entry.Answer ?? "", TextWrapping = TextWrapping.Wrap });
                if (entry.Rows.Count > 0)
                {
                    var rowsGrid = new Grid { Margin = new Thickness(0, 6, 0, 0) };
                    rowsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.4, GridUnitType.Star) });
                    rowsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                    var idx = 0;
                    foreach (var (label, value) in entry.Rows)
                    {
                        rowsGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
                        var l = new TextBlock { Text = label, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 2, 6, 2) };
                        var v = new TextBlock { Text = value, Foreground = Ui.Res("Muted"), FlowDirection = FlowDirection.LeftToRight, HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 2, 0, 2), TextWrapping = TextWrapping.Wrap };
                        Grid.SetRow(l, idx); Grid.SetRow(v, idx); Grid.SetColumn(v, 1);
                        rowsGrid.Children.Add(l); rowsGrid.Children.Add(v);
                        idx++;
                    }
                    stack.Children.Add(rowsGrid);
                }
                _chatPanel.Children.Add(new Border
                {
                    Background = Brushes.White, BorderBrush = Ui.Res("Line"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(8),
                    Padding = new Thickness(10, 7, 10, 7), Margin = new Thickness(0, 0, 40, 6), HorizontalAlignment = HorizontalAlignment.Left, Child = stack,
                });
            }
        }
        _chatScroll?.ScrollToEnd();
    }

    private async Task AskAsync(string question)
    {
        if (string.IsNullOrWhiteSpace(question) || _busy) return;
        question = question.Trim();
        _busy = true;
        _chat.Add(new ChatEntry { Question = question });
        if (_askBox is not null) _askBox.Text = "";
        RenderChat();
        try
        {
            using var doc = JsonDocument.Parse(await _session.Api.SendRawAsync(HttpMethod.Post, "/api/assistant", JsonSerializer.Serialize(new { question, lang = Loc.IsArabic ? "ar" : "en" })));
            var root = doc.RootElement;
            var answer = Str(root, "answer");
            var rows = new List<(string, string)>();
            if (root.TryGetProperty("rows", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var r in arr.EnumerateArray())
                {
                    if (r.ValueKind != JsonValueKind.Array) continue;
                    var cells = r.EnumerateArray().Select((c) => c.ValueKind == JsonValueKind.String ? c.GetString() ?? "" : c.ToString()).ToList();
                    if (cells.Count >= 2) rows.Add((cells[0], cells[1]));
                    else if (cells.Count == 1) rows.Add((cells[0], ""));
                }
            }
            _chat.Add(new ChatEntry { Answer = answer, Rows = rows });
        }
        catch (Exception ex) { _chat.Add(new ChatEntry { Answer = ex.Message }); }
        finally { _busy = false; }
        RenderChat();
    }

    // ---------- daily closing report ----------

    private void PrintClosingReport()
    {
        if (_data.ValueKind != JsonValueKind.Object) return;
        var daily = _data.TryGetProperty("daily", out var d) ? d : default;
        var today = daily.ValueKind == JsonValueKind.Object && daily.TryGetProperty("today", out var t) ? t : default;
        var rec = Array(_data, "reconcile").FirstOrDefault();
        var day = Str(daily, "day", DateTime.Today.ToString("yyyy-MM-dd"));
        var rows = new List<string[]>
        {
            new[] { Loc.T("عدد الفواتير", "Invoices"), Long(today, "count").ToString() },
            new[] { Loc.T("المبيعات", "Sales"), Money(Long(today, "total")) },
            new[] { Loc.T("صافي قبل الضريبة", "Net before VAT"), Money(Long(today, "net")) },
            new[] { Loc.T("ضريبة القيمة المضافة", "VAT"), Money(Long(today, "vat")) },
            new[] { Loc.T("الخصومات", "Discounts"), Money(Long(today, "discount")) },
            new[] { Loc.T("المرتجعات", "Refunds"), Money(Long(today, "refunds")) },
            new[] { Loc.T("تكلفة البضاعة", "Cost of goods"), Money(Long(today, "cost")) },
            new[] { Loc.T("المصروفات", "Expenses"), Money(Long(today, "expenses")) },
            new[] { Loc.T("الربح التقريبي", "Estimated profit"), Money(Long(today, "profit")) },
        };
        if (rec.ValueKind == JsonValueKind.Object)
        {
            rows.Add(new[] { Loc.T("طرق الدفع: نقد", "Payment methods: Cash"), Money(Long(rec, "cash")) });
            rows.Add(new[] { Loc.T("طرق الدفع: شبكة وتحويل", "Payment methods: Card and transfer"), Money(Long(rec, "card") + Long(rec, "transfer")) });
            rows.Add(new[] { Loc.T("طرق الدفع: آجل", "Payment methods: Credit"), Money(Long(rec, "credit")) });
        }
        foreach (var p in Array(daily, "top"))
            rows.Add(new[] { Loc.T("أبرز الأصناف: ", "Top items: ") + NameOf(p) + $" × {Loc.Qty(Dbl(p, "qty") ?? 0)}", Money(Long(p, "total")) });
        var summary = Loc.T("أصناف قاربت على النفاد", "Low-stock items") + $": {Long(daily, "low_stock_count")} | " +
                      Loc.T("قريبة الانتهاء", "Expiring") + $": {Long(daily, "expiring_count")} | " +
                      Loc.T("تنبيهات", "Alerts") + $": {Long(daily, "open_alerts")}";
        PrintService.PrintTable(Window.GetWindow(this) ?? Application.Current.MainWindow, Loc.T("تقرير الإغلاق اليومي", "Daily closing report") + " " + day, summary,
            new[] { Loc.T("البند", "Item"), Loc.T("المبلغ", "Amount") }, rows, _session.Settings);
    }
}
