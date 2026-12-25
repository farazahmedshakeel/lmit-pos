using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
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
        SearchLabel.Text = Loc.T("بحث", "Search");
        Loaded += async (_, _) => await ReloadAsync();
    }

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
        var value = InputDialog.Show(Window.GetWindow(this), Loc.T("المخزون الحالي: ", "Current stock: ") + p.StockText + " — " + Loc.T("المخزون الجديد", "New stock"), p.StockText);
        if (value is null) return;
        if (!double.TryParse(value.Trim(), System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture, out var target)) { StatusText.Text = Loc.T("اكتب رقماً صحيحاً.", "Enter a valid number."); return; }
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
        if (MessageBox.Show(Loc.T($"حذف المنتج \"{p.DisplayName}\"؟", $"Delete product \"{p.DisplayName}\"?"), "SnS PoS", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        try
        {
            await _session.Api.DeleteAsync($"/api/products/{p.Id}");
            await ReloadAsync();
            StatusText.Text = Loc.T("تم حذف المنتج.", "Product deleted.");
        }
        catch (Exception ex) { StatusText.Text = ex.Message; }
    }
}
