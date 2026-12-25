using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using Microsoft.Win32;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class ProductsView : UserControl
{
    private readonly AppSession _session;
    private List<Product> _visible = new();

    public ProductsView(AppSession session)
    {
        _session = session;
        InitializeComponent();
        FlowDirection = Loc.Direction;
        AddButton.Content = Loc.T("منتج جديد", "New product");
        EditButton.Content = Loc.T("تعديل", "Edit");
        StockButton.Content = Loc.T("تعديل المخزون", "Adjust stock");
        DeleteButton.Content = Loc.T("حذف", "Delete");
        LabelButton.Content = Loc.T("ملصقات الباركود", "Barcode labels");
        CardButton.Content = Loc.T("بطاقة الصنف", "Product card");
        ExportButton.Content = Loc.T("تصدير CSV", "Export CSV");
        ImportButton.Content = Loc.T("استيراد CSV / TSV", "Import CSV / TSV");
        PriceListButton.Content = Loc.T("قائمة الأسعار", "Price list");
        InventoryButton.Content = Loc.T("طباعة A4", "Print A4");
        SampleButton.Content = Loc.T("تحميل منتجات تجريبية", "Load sample products");
        SampleButton.Visibility = _session.Products.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        SearchLabel.Text = Loc.T("بحث", "Search");
        Loaded += async (_, _) => await ReloadAsync();
    }

    private bool CanAdjust => string.Equals(_session.State.User?.Role, "owner", StringComparison.OrdinalIgnoreCase)
        || (_session.State.User?.Permissions.Contains("inventory.adjust") ?? false);

    private async Task ReloadAsync()
    {
        StatusText.Text = Loc.T("جارٍ التحميل...", "Loading...");
        try
        {
            await _session.ReloadProductsAsync();
            Filter();
            StatusText.Text = "";
        }
        catch (Exception ex) { StatusText.Text = ex.Message; }
        SampleButton.Visibility = _session.Products.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void Filter()
    {
        var q = SearchBox.Text.Trim().ToLowerInvariant();
        IEnumerable<Product> list = _session.Products;
        if (q.Length > 0)
            list = list.Where((p) => $"{p.NameAr} {p.NameEn} {p.Barcode} {p.Sku} {p.Category} {p.Unit}".ToLowerInvariant().Contains(q));
        _visible = list.ToList();
        Grid.ItemsSource = _visible;
    }

    private void Search_TextChanged(object sender, TextChangedEventArgs e) => Filter();

    private async void Label_Click(object sender, RoutedEventArgs e)
    {
        try { await _session.ReloadProductsAsync(); }
        catch (Exception ex) { StatusText.Text = ex.Message; return; }
        new LabelDesignerWindow(_session) { Owner = Window.GetWindow(this) }.ShowDialog();
    }

    private async void Add_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new ProductEditWindow(_session, null) { Owner = Window.GetWindow(this) };
        if (dialog.ShowDialog() == true) await ReloadAsync();
    }

    private async void Edit_Click(object sender, RoutedEventArgs e)
    {
        if (Grid.SelectedItem is not Product p) { StatusText.Text = Loc.T("اختر منتجاً أولاً.", "Select a product first."); return; }
        var dialog = new ProductEditWindow(_session, p) { Owner = Window.GetWindow(this) };
        if (dialog.ShowDialog() == true) await ReloadAsync();
    }

    private async void Stock_Click(object sender, RoutedEventArgs e)
    {
        if (Grid.SelectedItem is not Product p) { StatusText.Text = Loc.T("اختر منتجاً أولاً.", "Select a product first."); return; }
        await AdjustStockAsync(p);
    }

    private async Task AdjustStockAsync(Product p)
    {
        var value = InputDialog.Show(Window.GetWindow(this), Loc.T("المخزون الحالي: ", "Current stock: ") + p.StockText + " — " + Loc.T("المخزون الجديد", "New stock"), p.StockText);
        if (value is null) return;
        if (!double.TryParse(value.Trim(), NumberStyles.Number, CultureInfo.InvariantCulture, out var target)) { StatusText.Text = Loc.T("اكتب رقماً صحيحاً.", "Enter a valid number."); return; }
        try
        {
            var delta = (int)Math.Round(target - p.Stock);
            if (delta == 0) return;
            await _session.Api.PostAsync<JsonElement>($"/api/products/{p.Id}/stock", new { delta });
            await ReloadAsync();
            StatusText.Text = Loc.T("تم تحديث المخزون.", "Stock updated.");
        }
        catch (Exception ex) { StatusText.Text = ex.Message; }
    }

    private async void Delete_Click(object sender, RoutedEventArgs e)
    {
        if (Grid.SelectedItem is not Product p) { StatusText.Text = Loc.T("اختر منتجاً أولاً.", "Select a product first."); return; }
        if (!Ui.Confirm(Window.GetWindow(this), Loc.T($"حذف المنتج \"{p.DisplayName}\"?", $"Delete product \"{p.DisplayName}\"?"), Loc.T("حذف منتج", "Delete product"), danger: true, confirmText: Loc.T("حذف", "Delete"))) return;
        try
        {
            await _session.Api.DeleteAsync($"/api/products/{p.Id}");
            await ReloadAsync();
            StatusText.Text = Loc.T("تم حذف المنتج.", "Product deleted.");
        }
        catch (Exception ex) { StatusText.Text = ex.Message; }
    }

    private async void Card_Click(object sender, RoutedEventArgs e)
    {
        if (Grid.SelectedItem is not Product p) { StatusText.Text = Loc.T("اختر منتجاً أولاً.", "Select a product first."); return; }
        var owner = Window.GetWindow(this);
        var margin = p.Price > 0 ? (int)Math.Round((p.Price - p.Cost) * 100.0 / p.Price, MidpointRounding.AwayFromZero) : 0;
        var form = new FormWindow(owner, Loc.T("بطاقة الصنف", "Product card"), 620) { Owner = owner };
        var head = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 10) };
        head.Children.Add(new TextBlock { Text = p.NameAr, FontSize = 18, FontWeight = FontWeights.Bold, Margin = new Thickness(0, 0, 10, 0) });
        head.Children.Add(new TextBlock { Text = p.NameEn, FontSize = 14, Foreground = (Brush)Ui.Res("Muted"), VerticalAlignment = VerticalAlignment.Center });
        form.Add(head);
        var stats = new UniformGrid { Columns = 4, Margin = new Thickness(0, 0, 0, 10) };
        foreach (var (value, key) in new[]
        {
            (Loc.Money(p.Price), Loc.T("السعر", "Price")),
            (Loc.Money(p.Cost), Loc.T("التكلفة", "Cost")),
            (margin + "%", Loc.T("الهامش", "Margin")),
            (p.StockText, Loc.T("المخزون", "Stock")),
        })
        {
            var cell = new StackPanel { Margin = new Thickness(0, 0, 8, 4) };
            cell.Children.Add(new TextBlock { Text = value, FontSize = 17, FontWeight = FontWeights.SemiBold });
            cell.Children.Add(new TextBlock { Text = key, FontSize = 11.5, Foreground = (Brush)Ui.Res("Muted") });
            stats.Children.Add(cell);
        }
        form.Add(stats);
        var rows = new (string Key, string Value)[]
        {
            (Loc.T("الباركود", "Barcode"), OrDash(p.Barcode)),
            (Loc.T("القسم", "Category"), OrDash(p.Category)),
            (Loc.T("الوحدة", "Unit"), OrDash(p.Unit)),
            (Loc.T("رمز الصنف", "SKU"), OrDash(p.Sku)),
            (Loc.T("حد التنبيه", "Low stock"), p.LowStock.ToString("0.##", CultureInfo.InvariantCulture)),
            (Loc.T("تاريخ الانتهاء", "Expiry"), string.IsNullOrWhiteSpace(p.Expiry) ? Loc.T("بدون تاريخ", "No expiry") : p.Expiry),
            (Loc.T("إيقاف البيع", "Stop sale"), p.StopSale != 0 ? Loc.T("موقوف", "Stopped") : "-"),
            (Loc.T("الخصم", "Discount"), p.Discount + "%"),
            (Loc.T("الضريبة", "VAT"), p.Tax + "%"),
            (Loc.T("ملاحظات", "Notes"), OrDash(p.Note)),
            (Loc.T("الوصف", "Description"), OrDash(p.Description)),
            (Loc.T("الحالة", "Status"), p.Active != 0 ? Loc.T("فعال", "Active") : Loc.T("مؤرشف", "Archived")),
        };
        var table = new DataGrid
        {
            Height = 300, IsReadOnly = true, AutoGenerateColumns = false, CanUserAddRows = false,
            HeadersVisibility = DataGridHeadersVisibility.None, GridLinesVisibility = DataGridGridLinesVisibility.Horizontal,
            Margin = new Thickness(0, 0, 0, 8),
        };
        var keyCol = new DataGridTextColumn { Binding = new System.Windows.Data.Binding("Key"), Width = 150 };
        var valCol = new DataGridTextColumn { Binding = new System.Windows.Data.Binding("Value"), Width = new DataGridLength(1, DataGridLengthUnitType.Star) };
        table.Columns.Add(keyCol);
        table.Columns.Add(valCol);
        table.ItemsSource = rows.Select((r) => new { r.Key, r.Value }).ToList();
        form.Add(table);
        var doEdit = false;
        var doStock = false;
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 4, 0, 0) };
        if (CanAdjust)
            buttons.Children.Add(Ui.Button(Loc.T("تعديل المخزون", "Adjust stock"), "LineButton", (_, _) => { doStock = true; form.Close(); }, 8));
        buttons.Children.Add(Ui.Button(Loc.T("تعديل", "Edit"), "PrimaryButton", (_, _) => { doEdit = true; form.Close(); }, 8));
        buttons.Children.Add(Ui.Button(Loc.T("إغلاق", "Close"), "LineButton", (_, _) => form.Close(), 0));
        form.Add(buttons);
        form.ShowDialog();
        if (doEdit)
        {
            var dialog = new ProductEditWindow(_session, p) { Owner = owner };
            if (dialog.ShowDialog() == true) await ReloadAsync();
        }
        else if (doStock)
        {
            await AdjustStockAsync(p);
        }
    }

    private async void Export_Click(object sender, RoutedEventArgs e)
    {
        try { await _session.ReloadProductsAsync(); }
        catch (Exception ex) { StatusText.Text = ex.Message; return; }
        var dialog = new SaveFileDialog
        {
            Title = Loc.T("تصدير CSV", "Export CSV"),
            FileName = $"sns-products-{DateTime.Now:yyyy-MM-dd}.csv",
            Filter = "CSV|*.csv",
        };
        if (dialog.ShowDialog(Window.GetWindow(this)) != true) return;
        var headers = new[] { "barcode", "name_ar", "name_en", "category", "unit", "price", "cost", "stock", "low_stock", "expiry", "stop_sale", "note", "discount", "tax", "active" };
        var sb = new StringBuilder();
        sb.Append('\uFEFF').Append(string.Join(",", headers)).Append("\r\n");
        foreach (var p in _session.Products)
        {
            var row = new[]
            {
                p.Barcode, p.NameAr, p.NameEn, p.Category, p.Unit, MoneyText(p.Price), MoneyText(p.Cost),
                p.Stock.ToString("0.###", CultureInfo.InvariantCulture),
                p.LowStock.ToString("0.###", CultureInfo.InvariantCulture),
                p.Expiry, p.StopSale != 0 ? "1" : "0", p.Note, p.Discount.ToString(), p.Tax.ToString(), p.Active != 0 ? "1" : "0",
            };
            sb.Append(string.Join(",", row.Select(CsvCell))).Append("\r\n");
        }
        try
        {
            await File.WriteAllTextAsync(dialog.FileName, sb.ToString(), new UTF8Encoding(false));
            StatusText.Text = Loc.T($"تم تصدير {_session.Products.Count} منتجاً.", $"Exported {_session.Products.Count} products.");
        }
        catch (Exception ex) { StatusText.Text = ex.Message; }
    }

    private async void Import_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new OpenFileDialog
        {
            Title = Loc.T("استيراد CSV / TSV", "Import CSV / TSV"),
            Filter = "CSV / TSV|*.csv;*.tsv;*.txt|All files|*.*",
        };
        if (dialog.ShowDialog(Window.GetWindow(this)) != true) return;
        StatusText.Text = Loc.T("جارٍ الاستيراد...", "Importing...");
        try
        {
            var text = await File.ReadAllTextAsync(dialog.FileName);
            var parsed = ProductCsv.Parse(text, _session.Settings.Store.VatIncluded);
            if (parsed.NoNameColumn || parsed.Products.Count == 0)
            {
                StatusText.Text = Loc.T("الملف لا يحتوي على منتجات. تأكد من وجود عمود للاسم وعمود للسعر.", "The file has no products. Make sure it has a name column and a price column.");
                return;
            }
            long inserted = 0, updated = 0;
            for (var i = 0; i < parsed.Products.Count; i += 1500)
            {
                var chunk = parsed.Products.Skip(i).Take(1500).ToList();
                var reply = await _session.Api.PostAsync<JsonElement>("/api/products/import", new { products = chunk, branch_id = _session.BranchId });
                if (reply.TryGetProperty("inserted", out var ins) && ins.TryGetInt64(out var n)) inserted += n;
                if (reply.TryGetProperty("updated", out var upd) && upd.TryGetInt64(out var u)) updated += u;
            }
            await ReloadAsync();
            var skipped = parsed.Skipped > 0 ? " — " + Loc.T($"تم تخطي {parsed.Skipped} صف بلا اسم", $"{parsed.Skipped} rows without a name skipped") : "";
            StatusText.Text = Loc.T($"تم الاستيراد: +{inserted} جديد، {updated} محدّث{skipped}", $"Imported: +{inserted} new, {updated} updated{skipped}");
        }
        catch (Exception ex) { StatusText.Text = ex.Message; }
    }

    private async void PriceList_Click(object sender, RoutedEventArgs e)
    {
        try { if (_session.Products.Count == 0) await _session.ReloadProductsAsync(); } catch { /* print empty list */ }
        var list = _session.Products.Where((p) => p.Active != 0).ToList();
        var headers = new[] { Loc.T("الباركود", "Barcode"), Loc.T("الصنف", "Item"), Loc.T("الوحدة", "Unit"), Loc.T("السعر", "Price") };
        var rows = list.Select((p) => new[] { OrDash(p.Barcode), p.DisplayName, OrDash(p.Unit), Loc.Money(p.Price) }).ToList();
        PrintService.PrintTable(Window.GetWindow(this), Loc.T("قائمة الأسعار", "Price list"), DateTime.Now.ToString("yyyy-MM-dd HH:mm"), headers, rows, _session.Settings);
    }

    private async void Inventory_Click(object sender, RoutedEventArgs e)
    {
        try { if (_session.Products.Count == 0) await _session.ReloadProductsAsync(); } catch { /* print empty list */ }
        var list = _session.Products.Where((p) => p.Active != 0).ToList();
        var headers = new[]
        {
            Loc.T("الباركود", "Barcode"), Loc.T("الصنف", "Item"), Loc.T("القسم", "Category"), Loc.T("الوحدة", "Unit"),
            Loc.T("التكلفة", "Cost"), Loc.T("السعر", "Price"), Loc.T("المخزون", "Stock"), Loc.T("الانتهاء", "Expiry"),
        };
        var rows = list.Select((p) => new[]
        {
            OrDash(p.Barcode), p.DisplayName, OrDash(p.Category), OrDash(p.Unit),
            Loc.Money(p.Cost), Loc.Money(p.Price), p.StockText, OrDash(p.Expiry),
        }).ToList();
        PrintService.PrintTable(Window.GetWindow(this), Loc.T("جرد المخزون", "Inventory list"), DateTime.Now.ToString("yyyy-MM-dd HH:mm"), headers, rows, _session.Settings);
    }

    private async void Sample_Click(object sender, RoutedEventArgs e)
    {
        StatusText.Text = Loc.T("جارٍ تحميل المنتجات التجريبية...", "Loading sample products...");
        try
        {
            var reply = await _session.Api.PostAsync<JsonElement>("/api/products/import", new { products = ProductCsv.SampleProducts(), branch_id = _session.BranchId });
            await ReloadAsync();
            var inserted = reply.TryGetProperty("inserted", out var ins) && ins.TryGetInt64(out var n) ? n : 0;
            StatusText.Text = Loc.T($"تم تحميل المنتجات التجريبية: +{inserted}", $"Sample products loaded: +{inserted}");
        }
        catch (Exception ex) { StatusText.Text = ex.Message; }
    }

    private static string OrDash(string? value) => string.IsNullOrWhiteSpace(value) ? "-" : value;

    private static string MoneyText(long halalas) => (halalas / 100m).ToString("0.00", CultureInfo.InvariantCulture);

    private static string CsvCell(string? value)
    {
        var text = value ?? "";
        return text.IndexOfAny(new[] { '"', ',', '\r', '\n' }) >= 0 ? $"\"{text.Replace("\"", "\"\"")}\"" : text;
    }
}
