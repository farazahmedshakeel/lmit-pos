using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Operational alerts: low stock, failed payments, printer failures, unusual discounts, refunds and register differences.</summary>
public sealed class AlertsWindow : Window
{
    private readonly AppSession _session;
    private readonly Action<string>? _navigate;
    private readonly StackPanel _list = new();
    private readonly TextBlock _status = Ui.Status();

    public AlertsWindow(AppSession session, Action<string>? navigate = null)
    {
        _session = session;
        _navigate = navigate;
        Title = Loc.T("التنبيهات التشغيلية", "Operational alerts");
        Width = 760;
        Height = 640;
        MinWidth = 480;
        MinHeight = 400;
        FlowDirection = Loc.Direction;
        Background = Ui.Res("Cream50");
        WindowStartupLocation = WindowStartupLocation.CenterOwner;

        var body = new StackPanel { Margin = new Thickness(16) };
        body.Children.Add(Ui.SectionTitle(Loc.T("التنبيهات التشغيلية", "Operational alerts")));
        body.Children.Add(new TextBlock
        {
            Text = Loc.T("تنبيهات للمدراء عن المخزون والمدفوعات والطابعات والخصومات والمرتجعات وفروقات الصندوق. اضبط الحدود من مركز الأتمتة في الإعدادات.",
                "Notifications for managers about stock, payments, printers, discounts, refunds and register differences. Set thresholds in the Automation Center in Settings."),
            Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 10), FontSize = 12.5,
        });
        body.Children.Add(_list);
        body.Children.Add(_status);
        var buttons = new WrapPanel { Margin = new Thickness(0, 12, 0, 0) };
        buttons.Children.Add(Ui.Button(Loc.T("تعليم الكل كمقروء", "Mark all read"), "LineButton", (_, _) => _ = MarkAllAsync(), 8));
        buttons.Children.Add(Ui.Button(Loc.T("تحديث", "Refresh"), "LineButton", (_, _) => _ = LoadAsync(), 8));
        buttons.Children.Add(Ui.Button(Loc.T("إغلاق", "Close"), "LineButton", (_, _) => Close(), 0));
        body.Children.Add(buttons);
        Content = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = body };
        Loaded += async (_, _) => await LoadAsync();
    }

    private static readonly Dictionary<string, (string Ar, string En)> TypeLabels = new()
    {
        ["low_stock"] = ("مخزون منخفض", "Low stock"),
        ["payment_failed"] = ("فشل دفع", "Payment failed"),
        ["printer_failed"] = ("فشل طابعة", "Printer failure"),
        ["unusual_discount"] = ("خصم غير معتاد", "Unusual discount"),
        ["excessive_refund"] = ("مرتجعات كثيرة", "Excessive refunds"),
        ["register_discrepancy"] = ("فرق في الصندوق", "Register discrepancy"),
    };

    private static string Str(JsonElement e, string name, string fallback = "")
        => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? fallback : fallback;

    private static long Long(JsonElement e, string name)
        => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? (long)Math.Round(v.GetDouble()) : 0;

    private async Task LoadAsync()
    {
        _status.Text = Loc.T("جارٍ التحميل...", "Loading...");
        _list.Children.Clear();
        try
        {
            using var doc = JsonDocument.Parse(await _session.Api.GetRawAsync($"/api/alerts?branch={_session.BranchId}"));
            var root = doc.RootElement;
            var any = false;
            if (root.TryGetProperty("low_stock", out var low) && low.ValueKind == JsonValueKind.Array)
            {
                foreach (var p in low.EnumerateArray())
                {
                    any = true;
                    _list.Children.Add(Row(Loc.T("مخزون منخفض", "Low stock"), "warn",
                        Loc.IsArabic ? Str(p, "name_ar", Str(p, "name_en")) : (Str(p, "name_en").Length > 0 ? Str(p, "name_en") : Str(p, "name_ar")),
                        Loc.T("المخزون: ", "Stock: ") + Loc.Qty(p.TryGetProperty("stock", out var st) && st.ValueKind == JsonValueKind.Number ? st.GetDouble() : 0) + " · " + Loc.T("حد التنبيه: ", "Alert level: ") + Loc.Qty(p.TryGetProperty("low_stock", out var ls) && ls.ValueKind == JsonValueKind.Number ? ls.GetDouble() : 0),
                        null, () => { Close(); _navigate?.Invoke("products"); return Task.CompletedTask; }));
                }
            }
            if (root.TryGetProperty("alerts", out var alerts) && alerts.ValueKind == JsonValueKind.Array)
            {
                foreach (var a in alerts.EnumerateArray())
                {
                    any = true;
                    var type = Str(a, "type");
                    var typeLabel = TypeLabels.TryGetValue(type, out var tl) ? Loc.T(tl.Ar, tl.En) : type;
                    var sev = Str(a, "severity", "warn");
                    var read = Str(a, "status") == "read";
                    var id = Long(a, "id");
                    var ts = Long(a, "ts");
                    _list.Children.Add(Row(typeLabel, sev, Str(a, "title"), Str(a, "detail"), Loc.When(ts),
                        read ? null : async () =>
                        {
                            try { await _session.Api.PostAsync<JsonElement>($"/api/alerts/{id}/read?branch={_session.BranchId}", new { }); }
                            catch (Exception ex) { _status.Text = ex.Message; }
                            await LoadAsync();
                        }, read));
                }
            }
            if (!any) _list.Children.Add(new TextBlock { Text = Loc.T("لا توجد تنبيهات.", "No alerts."), Foreground = Ui.Res("Muted"), Margin = new Thickness(0, 4, 0, 4) });
            _status.Text = "";
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }

    private async Task MarkAllAsync()
    {
        try
        {
            await _session.Api.PostAsync<JsonElement>($"/api/alerts/read-all?branch={_session.BranchId}", new { });
            _status.Text = Loc.T("تم تعليم التنبيهات كمقروءة.", "All alerts marked as read.");
        }
        catch (Exception ex) { _status.Text = ex.Message; }
        await LoadAsync();
    }

    private Border Row(string chip, string severity, string title, string detail, string? time, Func<Task>? onRead, bool read = false)
    {
        var border = new Border
        {
            Background = Brushes.White, BorderBrush = Ui.Res("Line"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(8),
            Padding = new Thickness(10, 8, 10, 8), Margin = new Thickness(0, 0, 0, 6), Opacity = read ? 0.72 : 1,
        };
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var info = new StackPanel();
        var head = new WrapPanel();
        var bgKey = severity == "critical" ? "Danger" : severity == "warn" ? "Brass500" : "Forest700";
        head.Children.Add(new Border
        {
            CornerRadius = new CornerRadius(8), Padding = new Thickness(7, 1, 7, 1), Margin = new Thickness(0, 0, 8, 0),
            Background = (Brush)Ui.Res(bgKey),
            Child = new TextBlock { Text = chip, FontSize = 11, Foreground = Brushes.White },
        });
        if (!string.IsNullOrWhiteSpace(time)) head.Children.Add(new TextBlock { Text = time, FontSize = 11, Foreground = Ui.Res("Muted"), VerticalAlignment = VerticalAlignment.Center });
        info.Children.Add(head);
        if (!string.IsNullOrWhiteSpace(title)) info.Children.Add(new TextBlock { Text = title, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 3, 0, 0) });
        if (!string.IsNullOrWhiteSpace(detail)) info.Children.Add(new TextBlock { Text = detail, Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, FontSize = 12 });
        grid.Children.Add(info);
        if (onRead is not null)
        {
            var btn = Ui.Button(read ? Loc.T("مقروء", "Read") : Loc.T("مقروء", "Mark read"), "LineButton", async (_, _) => await onRead(), 0);
            btn.VerticalAlignment = VerticalAlignment.Center;
            Grid.SetColumn(btn, 1);
            grid.Children.Add(btn);
        }
        border.Child = grid;
        return border;
    }
}
