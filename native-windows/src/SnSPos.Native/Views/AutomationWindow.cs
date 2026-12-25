using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Business Automation Center and operational alert settings.</summary>
public sealed class AutomationWindow : Window
{
    private sealed record FieldDef(string Name, string Kind, string Ar, string En);
    private sealed record AutoDef(string Key, string Ar, string En, string HintAr, string HintEn, FieldDef[] Fields);

    private static readonly AutoDef[] Defs =
    {
        new("low_stock", "تنبيهات نقص المخزون", "Low-stock notifications",
            "تنبيه عند وصول الصنف لحد التنبيه أو عندما يكفي أيام قليلة فقط", "Alert when an item reaches its limit or only has a few days of cover",
            new[] { new FieldDef("use_forecast", "bool", "الاعتماد على توقع المبيعات", "Use sales forecast"), new FieldDef("days_left", "num", "تنبيه عندما يكفي (أيام)", "Alert when cover is below (days)") }),
        new("expiry", "تنبيهات الصلاحية", "Expiration alerts",
            "أصناف تنتهي صلاحيتها قريباً أو انتهت فعلاً", "Items about to expire or already expired",
            new[] { new FieldDef("days_ahead", "num", "التنبيه قبل (أيام)", "Warn ahead (days)") }),
        new("daily_summary", "ملخص الإغلاق اليومي", "Daily closing summary",
            "ملخص كامل لليوم للمالك: مبيعات، ربح، مصروفات، أبرز الأصناف", "Complete owner summary: sales, profit, expenses, top items",
            new[] { new FieldDef("show_on_dashboard", "bool", "عرضه في لوحة التحكم", "Show on the dashboard") }),
        new("sales_report", "تقارير المبيعات", "Sales reports",
            "مقارنة الأسبوع الحالي بالسابق", "Compare the last 7 days with the previous week",
            Array.Empty<FieldDef>()),
        new("customer_reminders", "تذكير العملاء", "Customer reminders",
            "عملاء عليهم أرصدة آجلة تحتاج متابعة", "Customers with outstanding credit balances",
            new[] { new FieldDef("min_balance", "money", "الحد الأدنى للرصيد (ر.س)", "Minimum balance (SAR)") }),
        new("purchase_suggestions", "اقتراحات الشراء", "Purchase suggestions",
            "كميات وتواريخ إعادة الطلب حسب سرعة البيع", "Reorder quantities and timing from sales velocity",
            new[] { new FieldDef("cover_days", "num", "تغطية المخزون (أيام)", "Stock cover target (days)"), new FieldDef("lead_days", "num", "مدة وصول الطلب (أيام)", "Supplier lead time (days)") }),
        new("unusual", "تنبيهات العمليات غير المعتادة", "Unusual transaction alerts",
            "إلغاءات وخصومات ومرتجعات وفروقات صندوق خارج المعتاد", "Voids, discounts, refunds and register gaps outside the norm",
            new[]
            {
                new FieldDef("max_discount_pct", "num", "أعلى نسبة خصم %", "Max discount %"), new FieldDef("max_voids", "num", "أعلى عدد إلغاءات (7 أيام)", "Max voids (7 days)"),
                new FieldDef("max_refunds", "num", "أعلى عدد مرتجعات (7 أيام)", "Max refunds (7 days)"), new FieldDef("night_sales", "bool", "تنبيه البيع بعد منتصف الليل", "Flag sales after midnight"),
                new FieldDef("cash_gap", "money", "فرق الصندوق المسموح (ر.س)", "Allowed register gap (SAR)"),
            }),
        new("employee_activity", "نشاط الموظفين", "Employee activity notifications",
            "عمليات حساسة مثل حذف المنتجات وتعديل المخزون وإعادة فتح الصندوق", "Sensitive actions such as deleting products, stock edits, reopening the register",
            new[] { new FieldDef("sensitive_limit", "num", "حد العمليات الحساسة (7 أيام)", "Sensitive action limit (7 days)") }),
    };

    private sealed class RowControls
    {
        public string Key { get; init; } = "";
        public CheckBox Enabled { get; set; } = null!;
        public CheckBox Notify { get; set; } = null!;
        public ComboBox Severity { get; set; } = null!;
        public ComboBox? Period { get; set; }
        public List<(string Name, string Kind, Control Control)> Fields { get; init; } = new();
    }

    private readonly AppSession _session;
    private readonly StackPanel _autoPanel = new() { Margin = new Thickness(0) };
    private readonly TextBlock _status = Ui.Status();
    private readonly List<RowControls> _rows = new();

    private CheckBox _alLowStock = null!, _alPayment = null!, _alPrinter = null!, _alDiscount = null!, _alRefund = null!, _alRegister = null!;
    private TextBox _alDiscountPct = null!, _alRefundAmount = null!, _alRefundCount = null!, _alCashDiff = null!;

    private bool CanManage => string.Equals(_session.State.User?.Role, "owner", StringComparison.OrdinalIgnoreCase)
        || (_session.State.User?.Permissions.Contains("settings.manage") ?? false);

    public AutomationWindow(AppSession session)
    {
        _session = session;
        Title = Loc.T("مركز أتمتة الأعمال", "Business Automation Center");
        Width = 900;
        Height = 800;
        MinWidth = 620;
        MinHeight = 500;
        FlowDirection = Loc.Direction;
        Background = Ui.Res("Cream50");
        WindowStartupLocation = WindowStartupLocation.CenterOwner;

        var body = new StackPanel { Margin = new Thickness(16) };
        body.Children.Add(Ui.SectionTitle(Loc.T("مركز أتمتة الأعمال", "Business Automation Center")));
        body.Children.Add(new TextBlock
        {
            Text = Loc.T("تحكم في السلوك التلقائي للنظام. كل أتمتة لها تفعيل وإعدادات وتفضيلات إشعار مستقلة. تظهر الإشعارات داخل التطبيق في المركز الذكي ولوحة التحكم.",
                "Control what runs automatically. Each automation has its own switch, settings and notification preferences. Notifications appear inside the app, in the Smart Center and on the dashboard."),
            Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 10),
        });
        body.Children.Add(_autoPanel);

        var autoButtons = new WrapPanel { Margin = new Thickness(0, 2, 0, 12) };
        if (CanManage)
        {
            autoButtons.Children.Add(Ui.Button(Loc.T("حفظ الأتمتة", "Save automations"), "PrimaryButton", (_, _) => _ = SaveAutomationAsync(), 8));
            autoButtons.Children.Add(Ui.Button(Loc.T("تحديث", "Refresh"), "LineButton", (_, _) => _ = LoadAsync(), 8));
        }
        body.Children.Add(autoButtons);

        // Operational alerts
        var alertsCard = new StackPanel();
        alertsCard.Children.Add(Ui.SectionTitle(Loc.T("التنبيهات التشغيلية", "Operational alerts")));
        alertsCard.Children.Add(new TextBlock
        {
            Text = Loc.T("ينبه النظام المدراء عند انخفاض المخزون أو فشل الدفع أو فشل الطابعة أو الخصومات غير المعتادة أو المرتجعات الكثيرة أو فروقات الصندوق.",
                "Managers are notified about low stock, failed payments, printer failures, unusual discounts, excessive refunds and register differences."),
            Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 8),
        });
        var flags = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
        _alLowStock = Flag(flags, Loc.T("المخزون", "Low stock"));
        _alPayment = Flag(flags, Loc.T("فشل الدفع", "Failed payments"));
        _alPrinter = Flag(flags, Loc.T("فشل الطابعة", "Printer failures"));
        _alDiscount = Flag(flags, Loc.T("الخصومات", "Unusual discounts"));
        _alRefund = Flag(flags, Loc.T("المرتجعات", "Excessive refunds"));
        _alRegister = Flag(flags, Loc.T("فروقات الصندوق", "Register differences"));
        alertsCard.Children.Add(flags);
        var grid = new UniformGrid { Columns = 2 };
        _alDiscountPct = NumField(grid, Loc.T("خصم غير معتاد إذا تجاوز %", "Unusual discount above %"));
        _alRefundAmount = NumField(grid, Loc.T("مرتجع كبير إذا تجاوز (ر.س)", "Large refund above (SAR)"));
        _alRefundCount = NumField(grid, Loc.T("عدد المرتجعات اليومية الأقصى", "Max refunds per day"));
        _alCashDiff = NumField(grid, Loc.T("فرق الصندوق المسموح (ر.س)", "Allowed register difference (SAR)"));
        alertsCard.Children.Add(grid);
        if (CanManage) alertsCard.Children.Add(Ui.Button(Loc.T("حفظ التنبيهات", "Save alerts"), "PrimaryButton", (_, _) => _ = SaveAlertsAsync(), 0));
        body.Children.Add(Ui.Card(alertsCard));
        body.Children.Add(_status);

        Content = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = body };
        FillAlerts(_session.Settings.Alerts);
        Loaded += async (_, _) => await LoadAsync();
    }

    private CheckBox Flag(Panel panel, string label)
    {
        var box = new CheckBox { Content = label, Margin = new Thickness(0, 0, 16, 6), IsEnabled = CanManage };
        panel.Children.Add(box);
        return box;
    }

    private TextBox NumField(Panel panel, string label)
    {
        var wrap = new StackPanel { Margin = new Thickness(0, 0, 14, 8) };
        wrap.Children.Add(Ui.Label(label));
        var box = new TextBox { FlowDirection = FlowDirection.LeftToRight, IsEnabled = CanManage };
        wrap.Children.Add(box);
        panel.Children.Add(wrap);
        return box;
    }

    private void FillAlerts(AlertsData a)
    {
        _alLowStock.IsChecked = a.LowStock;
        _alPayment.IsChecked = a.PaymentFailed;
        _alPrinter.IsChecked = a.PrinterFailed;
        _alDiscount.IsChecked = a.UnusualDiscount;
        _alRefund.IsChecked = a.ExcessiveRefund;
        _alRegister.IsChecked = a.RegisterDiscrepancy;
        _alDiscountPct.Text = a.DiscountPct.ToString("0.##", CultureInfo.InvariantCulture);
        _alRefundAmount.Text = (a.RefundAmount / 100.0).ToString("0.00", CultureInfo.InvariantCulture);
        _alRefundCount.Text = a.RefundCount.ToString(CultureInfo.InvariantCulture);
        _alCashDiff.Text = (a.CashDiff / 100.0).ToString("0.00", CultureInfo.InvariantCulture);
    }

    private async Task LoadAsync()
    {
        _status.Text = Loc.T("جارٍ التحميل...", "Loading...");
        try
        {
            using var doc = JsonDocument.Parse(await _session.Api.GetRawAsync("/api/automation"));
            var root = doc.RootElement.TryGetProperty("automation", out var a) ? a : doc.RootElement;
            RenderAutomation(root);
            var s = await _session.Api.GetAsync<SettingsResponse>("/api/settings");
            _session.Settings.Alerts = s.Settings.Alerts;
            FillAlerts(s.Settings.Alerts);
            _status.Text = "";
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }

    private static bool Bool(JsonElement obj, string name, bool fallback)
        => obj.TryGetProperty(name, out var v) && (v.ValueKind == JsonValueKind.True || v.ValueKind == JsonValueKind.False) ? v.GetBoolean() : fallback;

    private static double Number(JsonElement obj, string name, double fallback)
        => obj.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : fallback;

    private static string Str(JsonElement obj, string name, string fallback)
        => obj.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? fallback : fallback;

    private void RenderAutomation(JsonElement root)
    {
        _autoPanel.Children.Clear();
        _rows.Clear();
        foreach (var def in Defs)
        {
            var cfg = root.ValueKind == JsonValueKind.Object && root.TryGetProperty(def.Key, out var c) && c.ValueKind == JsonValueKind.Object ? c : default;
            var card = new Border
            {
                Style = (Style)Application.Current.Resources["Card"], Padding = new Thickness(14), Margin = new Thickness(0, 0, 0, 10),
            };
            var stack = new StackPanel();
            var head = new DockPanel { Margin = new Thickness(0, 0, 0, 4) };
            var enabled = new CheckBox { IsChecked = cfg.ValueKind == JsonValueKind.Object && Bool(cfg, "enabled", true), IsEnabled = CanManage, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 2, 8, 0) };
            DockPanel.SetDock(enabled, Dock.Left);
            var titles = new StackPanel();
            titles.Children.Add(new TextBlock { Text = Loc.T(def.Ar, def.En), FontWeight = FontWeights.SemiBold, FontSize = 14, TextWrapping = TextWrapping.Wrap });
            titles.Children.Add(new TextBlock { Text = Loc.T(def.HintAr, def.HintEn), Foreground = Ui.Res("Muted"), FontSize = 12, TextWrapping = TextWrapping.Wrap });
            head.Children.Add(enabled);
            head.Children.Add(titles);
            stack.Children.Add(head);

            var row = new RowControls { Key = def.Key, Enabled = enabled };
            var fieldsGrid = new UniformGrid { Columns = 2, Margin = new Thickness(0, 6, 0, 2) };
            foreach (var f in def.Fields)
            {
                if (f.Kind == "bool")
                {
                    var box = new CheckBox
                    {
                        Content = Loc.T(f.Ar, f.En), IsChecked = cfg.ValueKind == JsonValueKind.Object && Bool(cfg, f.Name, false),
                        IsEnabled = CanManage, Margin = new Thickness(0, 0, 14, 8),
                    };
                    row.Fields.Add((f.Name, f.Kind, box));
                    fieldsGrid.Children.Add(box);
                }
                else
                {
                    var wrap = new StackPanel { Margin = new Thickness(0, 0, 14, 8) };
                    wrap.Children.Add(Ui.Label(Loc.T(f.Ar, f.En)));
                    var value = cfg.ValueKind == JsonValueKind.Object ? Number(cfg, f.Name, 0) : 0;
                    var text = f.Kind == "money"
                        ? (value / 100.0).ToString("0.00", CultureInfo.InvariantCulture)
                        : Math.Round(value).ToString(CultureInfo.InvariantCulture);
                    var tb = new TextBox { Text = text, FlowDirection = FlowDirection.LeftToRight, IsEnabled = CanManage };
                    wrap.Children.Add(tb);
                    row.Fields.Add((f.Name, f.Kind, tb));
                    fieldsGrid.Children.Add(wrap);
                }
            }
            if (def.Fields.Length > 0) stack.Children.Add(fieldsGrid);

            if (def.Key == "sales_report")
            {
                var wrap = new StackPanel { Margin = new Thickness(0, 4, 14, 8), HorizontalAlignment = HorizontalAlignment.Left };
                wrap.Children.Add(Ui.Label(Loc.T("الفترة", "Period")));
                var combo = new ComboBox { Width = 180, IsEnabled = CanManage };
                var cur = cfg.ValueKind == JsonValueKind.Object ? Str(cfg, "period", "weekly") : "weekly";
                foreach (var (value, label) in new[] { ("daily", Loc.T("يومي", "Daily")), ("weekly", Loc.T("أسبوعي", "Weekly")), ("monthly", Loc.T("شهري", "Monthly")) })
                {
                    var item = new ComboBoxItem { Content = label, Tag = value };
                    combo.Items.Add(item);
                    if (value == cur) combo.SelectedItem = item;
                }
                if (combo.SelectedItem is null) combo.SelectedIndex = 1;
                row.Period = combo;
                wrap.Children.Add(combo);
                stack.Children.Add(wrap);
            }

            var pref = new Border { Background = Ui.Res("Cream50"), CornerRadius = new CornerRadius(7), Padding = new Thickness(10, 7, 10, 7), Margin = new Thickness(0, 4, 0, 0) };
            var prefPanel = new WrapPanel();
            prefPanel.Children.Add(new TextBlock { Text = Loc.T("تفضيلات الإشعار", "Notification preferences"), FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 14, 0) });
            var notify = new CheckBox
            {
                Content = Loc.T("إشعار داخل التطبيق", "In-app notification"), IsChecked = cfg.ValueKind == JsonValueKind.Object && Bool(cfg, "notify", true),
                IsEnabled = CanManage, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 14, 0),
            };
            row.Notify = notify;
            prefPanel.Children.Add(notify);
            prefPanel.Children.Add(new TextBlock { Text = Loc.T("أقل مستوى للإشعار: ", "Minimum level: "), VerticalAlignment = VerticalAlignment.Center, Foreground = Ui.Res("Muted") });
            var sev = new ComboBox { Width = 120, IsEnabled = CanManage };
            var curSev = cfg.ValueKind == JsonValueKind.Object ? Str(cfg, "severity_min", "info") : "info";
            foreach (var (value, label) in new[] { ("info", Loc.T("معلومة", "Info")), ("warn", Loc.T("تنبيه", "Warning")), ("critical", Loc.T("حرج", "Critical")) })
            {
                var item = new ComboBoxItem { Content = label, Tag = value };
                sev.Items.Add(item);
                if (value == curSev) sev.SelectedItem = item;
            }
            if (sev.SelectedItem is null) sev.SelectedIndex = 0;
            row.Severity = sev;
            prefPanel.Children.Add(sev);
            pref.Child = prefPanel;
            stack.Children.Add(pref);

            card.Child = stack;
            _autoPanel.Children.Add(card);
            _rows.Add(row);
        }
    }

    private async Task SaveAutomationAsync()
    {
        if (!CanManage) return;
        _status.Text = "";
        var outObj = new JsonObject();
        foreach (var row in _rows)
        {
            var obj = new JsonObject
            {
                ["enabled"] = row.Enabled.IsChecked == true,
                ["notify"] = row.Notify.IsChecked == true,
                ["severity_min"] = (row.Severity.SelectedItem as ComboBoxItem)?.Tag as string ?? "info",
            };
            if (row.Period is not null) obj["period"] = (row.Period.SelectedItem as ComboBoxItem)?.Tag as string ?? "weekly";
            foreach (var (name, kind, control) in row.Fields)
            {
                if (kind == "bool") obj[name] = ((CheckBox)control).IsChecked == true;
                else
                {
                    var text = ((TextBox)control).Text.Trim().Replace(',', '.');
                    if (!double.TryParse(text, NumberStyles.Number, CultureInfo.InvariantCulture, out var value) || value < 0)
                    {
                        _status.Text = Loc.T("اكتب رقماً صحيحاً في إعدادات الأتمتة.", "Enter a valid number in the automation settings.");
                        _status.Foreground = Ui.Res("Danger");
                        return;
                    }
                    obj[name] = kind == "money" ? (long)Math.Round(value * 100, MidpointRounding.AwayFromZero) : (long)Math.Round(value);
                }
            }
            outObj[row.Key] = obj;
        }
        try
        {
            await _session.Api.PutAsync<JsonElement>("/api/automation", new { automation = outObj });
            _status.Text = Loc.T("تم حفظ الأتمتة.", "Automations saved.");
            _status.Foreground = Ui.Res("Ok");
            await LoadAsync();
            _status.Text = Loc.T("تم حفظ الأتمتة.", "Automations saved.");
            _status.Foreground = Ui.Res("Ok");
        }
        catch (Exception ex) { _status.Text = ex.Message; _status.Foreground = Ui.Res("Danger"); }
    }

    private async Task SaveAlertsAsync()
    {
        if (!CanManage) return;
        _status.Text = "";
        if (!double.TryParse(_alDiscountPct.Text.Trim().Replace(',', '.'), NumberStyles.Number, CultureInfo.InvariantCulture, out var disc) || disc < 0 || disc > 100)
        {
            _status.Text = Loc.T("نسبة الخصم من 0 إلى 100.", "The discount percent must be 0 to 100."); _status.Foreground = Ui.Res("Danger"); return;
        }
        if (!Ui.TryMoney(_alRefundAmount.Text, out var refundAmount) || !Ui.TryMoney(_alCashDiff.Text, out var cashDiff))
        {
            _status.Text = Loc.T("اكتب مبالغ صحيحة.", "Enter valid amounts."); _status.Foreground = Ui.Res("Danger"); return;
        }
        if (!int.TryParse(_alRefundCount.Text.Trim(), out var refundCount) || refundCount < 0 || refundCount > 1000)
        {
            _status.Text = Loc.T("اكتب عدداً صحيحاً للمرتجعات.", "Enter a whole number for refunds."); _status.Foreground = Ui.Res("Danger"); return;
        }
        var alerts = new
        {
            low_stock = _alLowStock.IsChecked == true, payment_failed = _alPayment.IsChecked == true, printer_failed = _alPrinter.IsChecked == true,
            unusual_discount = _alDiscount.IsChecked == true, excessive_refund = _alRefund.IsChecked == true, register_discrepancy = _alRegister.IsChecked == true,
            discount_pct = disc, refund_amount = refundAmount, refund_count = refundCount, cash_diff = cashDiff,
        };
        try
        {
            await _session.Api.PutAsync<SettingsResponse>("/api/settings", new { alerts });
            await _session.ReloadAsync(false);
            FillAlerts(_session.Settings.Alerts);
            _status.Text = Loc.T("تم حفظ إعدادات التنبيهات.", "Alert settings saved.");
            _status.Foreground = Ui.Res("Ok");
        }
        catch (Exception ex) { _status.Text = ex.Message; _status.Foreground = Ui.Res("Danger"); }
    }
}
