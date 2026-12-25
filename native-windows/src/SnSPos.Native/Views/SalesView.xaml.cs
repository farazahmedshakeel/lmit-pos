using System.Globalization;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class SalesView : UserControl
{
    private readonly AppSession _session;

    public SalesView(AppSession session)
    {
        InitializeComponent();
        _session = session;
        FlowDirection = Loc.Direction;
        FromPicker.SelectedDate = DateTime.Today;
        ToPicker.SelectedDate = DateTime.Today;
        FromLabel.Text = Loc.T("من", "From");
        ToLabel.Text = Loc.T("إلى", "To");
        RefreshButton.Content = Loc.T("تحديث", "Refresh");
        ViewButton.Content = Loc.T("عرض الفاتورة", "View sale");
        PrintButton.Content = Loc.T("طباعة الإيصال", "Print receipt");
        ReturnButton.Content = Loc.T("استرداد", "Refund");
        VoidButton.Content = Loc.T("إلغاء الفاتورة", "Void sale");
        Loaded += async (_, _) => await LoadAsync();
    }

    private long FromMs() => new DateTimeOffset(DateTime.SpecifyKind((FromPicker.SelectedDate ?? DateTime.Today).Date, DateTimeKind.Local)).ToUnixTimeMilliseconds();
    private long ToMs() => new DateTimeOffset(DateTime.SpecifyKind((ToPicker.SelectedDate ?? DateTime.Today).Date.AddDays(1).AddMilliseconds(-1), DateTimeKind.Local)).ToUnixTimeMilliseconds();

    private void Refresh_Click(object sender, RoutedEventArgs e) => _ = LoadAsync();

    private async Task LoadAsync()
    {
        StatusText.Text = Loc.T("جارٍ التحميل...", "Loading...");
        RefreshButton.IsEnabled = false;
        try
        {
            var data = await _session.Api.GetAsync<SalesResponse>($"/api/sales?from={FromMs()}&to={ToMs()}&limit=200&branch={_session.BranchId}");
            Grid.ItemsSource = data.Sales;
            StatusText.Text = "";
        }
        catch (Exception ex) { StatusText.Text = ex.Message; }
        finally { RefreshButton.IsEnabled = true; }
    }

    private async Task<SaleDetailResponse?> GetSelectedDetailAsync()
    {
        if (Grid.SelectedItem is not Sale s) { StatusText.Text = Loc.T("اختر فاتورة أولاً.", "Select a sale first."); return null; }
        try { return await _session.Api.GetAsync<SaleDetailResponse>($"/api/sales/{s.Id}"); }
        catch (Exception ex) { StatusText.Text = ex.Message; return null; }
    }

    private async void View_Click(object sender, RoutedEventArgs e) => await ShowDetailAsync();

    private async void Grid_MouseDoubleClick(object sender, MouseButtonEventArgs e) => await ShowDetailAsync();

    private async Task ShowDetailAsync()
    {
        var detail = await GetSelectedDetailAsync();
        if (detail is null) return;
        new SaleDetailWindow(detail, _session) { Owner = Window.GetWindow(this) }.ShowDialog();
    }

    private async void Print_Click(object sender, RoutedEventArgs e)
    {
        var detail = await GetSelectedDetailAsync();
        if (detail is null) return;
        var err = await ReceiptPrinting.PrintWithPreviewAsync(Window.GetWindow(this), _session, detail);
        if (!string.IsNullOrWhiteSpace(err)) StatusText.Text = err;
    }

    private async void Void_Click(object sender, RoutedEventArgs e)
    {
        if (Grid.SelectedItem is not Sale s) { StatusText.Text = Loc.T("اختر فاتورة أولاً.", "Select a sale first."); return; }
        if (s.Status == "voided") { StatusText.Text = Loc.T("هذه الفاتورة ملغاة مسبقاً.", "This sale is already voided."); return; }
        if (!Ui.Confirm(Window.GetWindow(this),
                Loc.T($"إلغاء الفاتورة {s.Number}؟ سيعود المخزون وتُحذف من المبيعات. لا يمكن التراجع.", $"Void sale {s.Number}? Stock returns and the sale leaves sales totals. This cannot be undone."),
                Loc.T("إلغاء الفاتورة", "Void sale"), danger: true, confirmText: Loc.T("إلغاء الفاتورة", "Void sale"))) return;
        try
        {
            await _session.Api.PostAsync<JsonElement>($"/api/sales/{s.Id}/void", new { });
            await LoadAsync();
            StatusText.Text = Loc.T("تم إلغاء الفاتورة.", "Sale voided.");
        }
        catch (Exception ex) { StatusText.Text = ex.Message; }
    }

    private async void Return_Click(object sender, RoutedEventArgs e) => await ReturnAsync();

    private async Task ReturnAsync()
    {
        if (Grid.SelectedItem is not Sale s) { StatusText.Text = Loc.T("اختر فاتورة أولاً.", "Select a sale first."); return; }
        if (s.Status != "completed") { StatusText.Text = Loc.T("لا يمكن استرداد فاتورة ملغاة.", "A voided sale cannot be refunded."); return; }
        SaleDetailResponse detail;
        try { detail = await _session.Api.GetAsync<SaleDetailResponse>($"/api/sales/{s.Id}"); }
        catch (Exception ex) { StatusText.Text = ex.Message; return; }
        var items = detail.Items.Where((i) => i.ProductId is > 0).ToList();
        if (items.Count == 0) { StatusText.Text = Loc.T("لا توجد أصناف قابلة للاسترداد في هذه الفاتورة.", "This sale has no refundable items."); return; }

        var form = new FormWindow(Window.GetWindow(this), Loc.T("استرداد", "Refund") + " · " + detail.Sale.Number, 660);
        form.AddHint(Loc.T("اختر الأصناف والكميات المرتجعة. يرجع المبلغ بسعر البيع الفعلي بعد الخصم.", "Choose the returned items and quantities. The refund uses the paid price after any sale discount."));
        var ratio = detail.Sale.Gross > 0 ? (double)detail.Sale.Total / detail.Sale.Gross : 1.0;
        var rows = new List<(CheckBox Pick, TextBox Qty, TextBlock Refund, int ProductId, int Max, long Unit)>();
        var listPanel = new StackPanel();
        foreach (var item in items)
        {
            var max = Math.Max(1, (int)Math.Floor(item.Qty));
            var unit = (long)Math.Round(item.Price * ratio, MidpointRounding.AwayFromZero);
            var row = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 6) };
            var pick = new CheckBox { IsChecked = true, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 8, 0) };
            row.Children.Add(pick);
            row.Children.Add(new TextBlock { Text = item.DisplayName, Width = 210, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis });
            row.Children.Add(new TextBlock { Text = Loc.Qty(item.Qty), Width = 50, VerticalAlignment = VerticalAlignment.Center, Foreground = Ui.Res("Muted"), FlowDirection = FlowDirection.LeftToRight });
            var qty = new TextBox { Width = 58, Text = max.ToString(CultureInfo.InvariantCulture), FlowDirection = FlowDirection.LeftToRight, Margin = new Thickness(6, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center };
            row.Children.Add(qty);
            row.Children.Add(new TextBlock { Text = Loc.Money(unit), Width = 78, VerticalAlignment = VerticalAlignment.Center, FlowDirection = FlowDirection.LeftToRight, Foreground = Ui.Res("Muted") });
            var refund = new TextBlock { Width = 90, VerticalAlignment = VerticalAlignment.Center, FlowDirection = FlowDirection.LeftToRight, FontWeight = FontWeights.SemiBold };
            row.Children.Add(refund);
            rows.Add((pick, qty, refund, item.ProductId!.Value, max, unit));
            listPanel.Children.Add(row);
        }
        form.Add(new ScrollViewer { MaxHeight = 250, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, Content = listPanel, Margin = new Thickness(0, 0, 0, 8) });
        var totalText = new TextBlock { FontSize = 17, FontWeight = FontWeights.Bold, FlowDirection = FlowDirection.LeftToRight, Margin = new Thickness(0, 2, 0, 8) };
        void Recalc()
        {
            long total = 0;
            foreach (var r in rows)
            {
                var on = r.Pick.IsChecked == true;
                var q = on && int.TryParse(r.Qty.Text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed) ? Math.Clamp(parsed, 1, r.Max) : 0;
                r.Refund.Text = on ? Loc.Money(r.Unit * q) : "-";
                total += r.Unit * q;
            }
            totalText.Text = Loc.T("مبلغ الاسترداد: ", "Refund total: ") + Loc.Money(total);
        }
        foreach (var r in rows)
        {
            r.Pick.Checked += (_, _) => Recalc();
            r.Pick.Unchecked += (_, _) => Recalc();
            r.Qty.TextChanged += (_, _) => Recalc();
        }
        var credit = detail.Sale.Payment == "credit";
        var method = form.AddCombo(Loc.T("طريقة الاسترداد", "Refund method"), credit
            ? new[] { ("account", Loc.T("آجل (على حساب العميل)", "On account")) }
            : new[] { ("cash", Loc.T("نقداً", "Cash")), ("card", Loc.T("بطاقة", "Card")), ("mada", "mada"), ("account", Loc.T("آجل", "On account")) },
            credit ? "account" : "cash");
        if (credit) method.IsEnabled = false;
        var reason = form.AddText(Loc.T("السبب", "Reason"));
        form.Add(totalText);
        Recalc();
        form.AddOkCancel(Loc.T("استرداد", "Refund"), async () =>
        {
            var lines = new List<object>();
            foreach (var r in rows)
            {
                if (r.Pick.IsChecked != true) continue;
                if (!int.TryParse(r.Qty.Text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var q)) q = r.Max;
                q = Math.Clamp(q, 1, r.Max);
                lines.Add(new { product_id = r.ProductId, qty = q });
            }
            if (lines.Count == 0) throw new Exception(Loc.T("اختر صنفاً واحداً على الأقل.", "Choose at least one item."));
            var res = await _session.Api.PostAsync<JsonElement>("/api/returns", new
            {
                sale_id = detail.Sale.Id, items = lines, refund_method = FormWindow.ComboValue(method), reason = reason.Text.Trim(), branch_id = _session.BranchId,
            });
            form.DialogResult = true;
            var num = res.TryGetProperty("return", out var ret) && ret.TryGetProperty("number", out var n) ? n.GetString() ?? "" : "";
            await LoadAsync();
            try { await _session.ReloadProductsAsync(); } catch { /* sale and refund are saved */ }
            StatusText.Text = Loc.T("تم حفظ الاسترداد. ", "Refund saved. ") + num;
        });
        form.ShowDialog();
    }
}
