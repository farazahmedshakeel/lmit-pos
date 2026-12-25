using System.Globalization;
using System.Text.Json;
using System.Windows;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class ProductEditWindow : Window
{
    private readonly AppSession _session;
    private readonly Product? _product;

    public ProductEditWindow(AppSession session, Product? product)
    {
        _session = session; _product = product;
        InitializeComponent();
        FlowDirection = Loc.Direction;
        Title = product is null ? Loc.T("منتج جديد", "New product") : Loc.T("تعديل المنتج", "Edit product");
        TitleText.Text = Title;
        SaveButton.Content = Loc.T("حفظ", "Save");
        CancelButton.Content = Loc.T("إلغاء", "Cancel");
        NameArLabel.Text = Loc.T("الاسم بالعربية", "Name in Arabic");
        NameEnLabel.Text = Loc.T("الاسم بالإنجليزية", "Name in English");
        CategoryLabel.Text = Loc.T("التصنيف", "Category");
        BarcodeLabel.Text = Loc.T("الباركود", "Barcode");
        SkuLabel.Text = "SKU";
        UnitLabel.Text = Loc.T("الوحدة", "Unit");
        PriceLabel.Text = Loc.T("سعر البيع", "Selling price");
        CostLabel.Text = Loc.T("التكلفة", "Cost");
        StockLabel.Text = Loc.T("المخزون", "Stock");
        LowLabel.Text = Loc.T("حد التنبيه", "Low stock alert");
        ExpiryLabel.Text = Loc.T("تاريخ الانتهاء (YYYY-MM-DD)", "Expiry date (YYYY-MM-DD)");
        TaxLabel.Text = Loc.T("الضريبة %", "Tax %");
        DiscountLabel.Text = Loc.T("خصم المنتج %", "Product discount %");
        NoteLabel.Text = Loc.T("ملاحظة", "Note");
        StopSaleBox.Content = Loc.T("إيقاف البيع", "Stop sale");
        ActiveBox.Content = Loc.T("منتج نشط", "Active product");
        var p = product;
        NameArBox.Text = p?.NameAr ?? "";
        NameEnBox.Text = p?.NameEn ?? "";
        CategoryBox.Text = p?.Category ?? "";
        BarcodeBox.Text = p?.Barcode ?? "";
        SkuBox.Text = p?.Sku ?? "";
        UnitBox.Text = p?.Unit ?? "";
        PriceBox.Text = Loc.Money(p?.Price ?? 0);
        CostBox.Text = Loc.Money(p?.Cost ?? 0);
        StockBox.Text = Loc.Qty(p?.Stock ?? 0);
        LowBox.Text = Loc.Qty(p?.LowStock ?? 5);
        ExpiryBox.Text = p?.Expiry ?? "";
        TaxBox.Text = (p?.Tax ?? (session.Settings.Store.VatEnabled ? 15 : 0)).ToString(CultureInfo.InvariantCulture);
        DiscountBox.Text = (p?.Discount ?? 0).ToString(CultureInfo.InvariantCulture);
        NoteBox.Text = p?.Note ?? "";
        StopSaleBox.IsChecked = (p?.StopSale ?? 0) != 0;
        ActiveBox.IsChecked = p is null || p.Active != 0;
    }

    private static long? Money(string text, long fallback = 0)
    {
        if (string.IsNullOrWhiteSpace(text)) return fallback;
        if (!decimal.TryParse(text.Trim().Replace(',', '.'), NumberStyles.Number, CultureInfo.InvariantCulture, out var value) || value < 0) return null;
        return (long)Math.Round(value * 100, MidpointRounding.AwayFromZero);
    }

    private void ShowErr(string message) { ErrText.Text = message; ErrText.Visibility = Visibility.Visible; }

    private async void Save_Click(object sender, RoutedEventArgs e)
    {
        ErrText.Visibility = Visibility.Collapsed;
        var nameAr = NameArBox.Text.Trim();
        var nameEn = NameEnBox.Text.Trim();
        if (nameAr.Length == 0 && nameEn.Length == 0) { ShowErr(Loc.T("اكتب اسم المنتج.", "Enter the product name.")); return; }
        var price = Money(PriceBox.Text);
        if (price is null) { ShowErr(Loc.T("اكتب سعر بيع صحيحاً.", "Enter a valid selling price.")); return; }
        var cost = Money(CostBox.Text, 0);
        if (cost is null) { ShowErr(Loc.T("اكتب تكلفة صحيحة.", "Enter a valid cost.")); return; }
        if (!double.TryParse(StockBox.Text.Trim(), NumberStyles.Number, CultureInfo.InvariantCulture, out var stock) || stock < 0) { ShowErr(Loc.T("اكتب كمية مخزون صحيحة.", "Enter a valid stock quantity.")); return; }
        double.TryParse(LowBox.Text.Trim(), NumberStyles.Number, CultureInfo.InvariantCulture, out var low);
        if (low < 0) low = 0;
        int.TryParse(TaxBox.Text.Trim(), out var tax);
        int.TryParse(DiscountBox.Text.Trim(), out var discount);
        tax = Math.Clamp(tax, 0, 100);
        discount = Math.Clamp(discount, 0, 100);
        var body = new Dictionary<string, object?>
        {
            ["name_ar"] = nameAr,
            ["name_en"] = nameEn,
            ["category"] = CategoryBox.Text.Trim(),
            ["barcode"] = BarcodeBox.Text.Trim(),
            ["sku"] = SkuBox.Text.Trim(),
            ["unit"] = UnitBox.Text.Trim(),
            ["price"] = price.Value,
            ["cost"] = cost.Value,
            ["stock"] = (int)Math.Round(stock),
            ["low_stock"] = (int)Math.Round(low),
            ["expiry"] = ExpiryBox.Text.Trim(),
            ["tax"] = tax,
            ["discount"] = discount,
            ["note"] = NoteBox.Text.Trim(),
            ["stop_sale"] = StopSaleBox.IsChecked == true,
            ["active"] = ActiveBox.IsChecked == true,
            ["branch_id"] = _session.BranchId,
        };
        SaveButton.IsEnabled = false;
        try
        {
            if (_product is null) await _session.Api.PostAsync<JsonElement>("/api/products", body);
            else await _session.Api.PutAsync<JsonElement>($"/api/products/{_product.Id}", body);
            DialogResult = true;
        }
        catch (ApiException ex) { ShowErr(ex.Message); SaveButton.IsEnabled = true; }
        catch (Exception ex) { ShowErr(ex.Message); SaveButton.IsEnabled = true; }
    }

    private void Cancel_Click(object sender, RoutedEventArgs e) { DialogResult = false; }
}
