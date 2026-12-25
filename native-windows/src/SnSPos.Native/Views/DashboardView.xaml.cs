using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class DashboardView : UserControl
{
    private readonly AppSession _session;
    private readonly Action<string>? _navigate;

    public DashboardView(AppSession session, Action<string>? navigate = null)
    {
        InitializeComponent();
        _session = session;
        _navigate = navigate;
        FlowDirection = Loc.Direction;
        DashTitle.Text = Loc.T("لوحة التحكم", "Dashboard");
        DashSubtitle.Text = Loc.T("نظرة سريعة على مبيعات المتجر ومخزونه.", "A quick view of store sales and stock.");
        AttentionTitle.Text = Loc.T("يحتاج انتباهك", "Needs your attention");
        AttentionButton.Content = Loc.T("المركز الذكي", "Smart Center");
        FromPicker.SelectedDate = DateTime.Today;
        ToPicker.SelectedDate = DateTime.Today;
        FromLabel.Text = Loc.T("من", "From");
        ToLabel.Text = Loc.T("إلى", "To");
        RefreshButton.Content = Loc.T("تحديث", "Refresh");
        LblTotal.Text = Loc.T("إجمالي المبيعات", "Total sales");
        LblCount.Text = Loc.T("عدد الفواتير", "Invoices");
        LblCash.Text = Loc.T("النقد", "Cash");
        LblCard.Text = Loc.T("البطاقات", "Card");
        LblVat.Text = Loc.T("ضريبة القيمة المضافة", "VAT");
        LblProfit.Text = Loc.T("الربح", "Profit");
        LblReturns.Text = Loc.T("المرتجعات", "Returns");
        LblLow.Text = Loc.T("أصناف قليلة المخزون", "Low stock items");
        RecentTitle.Text = Loc.T("أحدث المبيعات", "Recent sales");
        TopTitle.Text = Loc.T("أكثر المنتجات مبيعاً", "Top products");
        LowTitle.Text = Loc.T("تنبيه المخزون", "Low stock");
        Loaded += async (_, _) => { await LoadAsync(); await LoadAttentionAsync(); };
    }

    private void Refresh_Click(object sender, RoutedEventArgs e) => _ = LoadAsync();

    private void Attention_Click(object sender, RoutedEventArgs e) => _navigate?.Invoke("insights");

    private async Task LoadAttentionAsync()
    {
        try
        {
            using var doc = JsonDocument.Parse(await _session.Api.GetRawAsync("/api/insights"));
            var items = new List<(string Severity, string Text)>();
            if (doc.RootElement.TryGetProperty("notifications", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var n in arr.EnumerateArray())
                {
                    var group = n.TryGetProperty("group", out var g) ? g.GetString() ?? "" : "";
                    if (group is "daily_summary" or "sales_report") continue;
                    var sev = n.TryGetProperty("severity", out var s) ? s.GetString() ?? "info" : "info";
                    var text = Loc.IsArabic
                        ? (n.TryGetProperty("ar", out var ar) ? ar.GetString() ?? "" : "")
                        : (n.TryGetProperty("en", out var en) ? en.GetString() ?? "" : "");
                    items.Add((sev, text));
                    if (items.Count >= 4) break;
                }
            }
            AttentionList.Children.Clear();
            if (items.Count == 0) { AttentionCard.Visibility = Visibility.Collapsed; return; }
            foreach (var (sev, text) in items)
            {
                var row = new DockPanel { Margin = new Thickness(0, 0, 0, 4) };
                var chip = new Border
                {
                    CornerRadius = new CornerRadius(8), Padding = new Thickness(8, 2, 8, 2), Margin = new Thickness(0, 0, 8, 0),
                    VerticalAlignment = VerticalAlignment.Top,
                    Background = (Brush)Ui.Res(sev == "critical" ? "Danger" : sev == "warn" ? "Brass500" : "Forest700"),
                    Child = new TextBlock { Text = sev == "critical" ? Loc.T("حرج", "Critical") : sev == "warn" ? Loc.T("تنبيه", "Warning") : Loc.T("معلومة", "Info"), FontSize = 11.5, Foreground = Brushes.White },
                };
                DockPanel.SetDock(chip, Dock.Left);
                row.Children.Add(chip);
                row.Children.Add(new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap, VerticalAlignment = VerticalAlignment.Center });
                AttentionList.Children.Add(row);
            }
            AttentionCard.Visibility = Visibility.Visible;
        }
        catch { AttentionCard.Visibility = Visibility.Collapsed; }
    }

    private async Task LoadAsync()
    {
        StatusText.Text = Loc.T("جارٍ التحميل...", "Loading...");
        RefreshButton.IsEnabled = false;
        try
        {
            var fromDate = (FromPicker.SelectedDate ?? DateTime.Today).Date;
            var toDate = (ToPicker.SelectedDate ?? DateTime.Today).Date.AddDays(1).AddMilliseconds(-1);
            var from = new DateTimeOffset(DateTime.SpecifyKind(fromDate, DateTimeKind.Local)).ToUnixTimeMilliseconds();
            var to = new DateTimeOffset(DateTime.SpecifyKind(toDate, DateTimeKind.Local)).ToUnixTimeMilliseconds();
            var data = await _session.Api.GetAsync<DashboardResponse>($"/api/dashboard?from={from}&to={to}&branch={_session.BranchId}");
            var t = data.Totals;
            ValTotal.Text = _session.FormatMoney(t.Total);
            ValCount.Text = t.Count.ToString();
            ValCash.Text = _session.FormatMoney(t.Cash);
            ValCard.Text = _session.FormatMoney(t.Card);
            ValVat.Text = _session.FormatMoney(t.Vat);
            ValProfit.Text = _session.FormatMoney(t.Profit);
            ValReturns.Text = _session.FormatMoney(t.Returns);
            ValLow.Text = data.LowStock.Count.ToString();
            RecentGrid.ItemsSource = data.Recent;
            TopGrid.ItemsSource = data.Top;
            LowGrid.ItemsSource = data.LowStock;
            StatusText.Text = "";
        }
        catch (Exception ex)
        {
            StatusText.Text = ex.Message;
        }
        finally { RefreshButton.IsEnabled = true; }
    }
}
