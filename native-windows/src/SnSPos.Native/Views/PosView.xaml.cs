using System.Collections.ObjectModel;
using System.Globalization;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class PosView : UserControl
{
    private sealed class CustomerOption
    {
        public int? Id { get; init; }
        public string Display { get; init; } = "";
    }

    private readonly AppSession _session;
    private readonly ObservableCollection<CartLine> _cart = new();
    private SaleDetailResponse? _lastSale;
    private List<Product> _visible = new();
    private readonly Dictionary<string, TextBox> _splitBoxes = new();
    private static readonly string[] SplitMethods = { "cash", "card", "mada", "transfer" };

    public PosView(AppSession session)
    {
        _session = session;
        InitializeComponent();
        FlowDirection = Loc.Direction;
        CartGrid.ItemsSource = _cart;
        ProductsTitle.Text = Loc.T("المنتجات", "Products");
        ProductsHint.Text = Loc.T("اكتب اسم المنتج أو الباركود ثم اضغط Enter. أو انقر مرتين على المنتج لإضافته.", "Type a product name or barcode and press Enter. Or double-click a product to add it.");
        CartTitle.Text = Loc.T("الطلب الحالي", "Current order");
        CustomerLabel.Text = Loc.T("العميل", "Customer");
        PlusButton.Content = "+";
        MinusButton.Content = "-";
        RemoveButton.Content = Loc.T("حذف", "Remove");
        ClearButton.Content = Loc.T("تفريغ", "Clear");
        SubtotalLabel.Text = Loc.T("المجموع", "Subtotal");
        DiscountLabel.Text = Loc.T("الخصم", "Discount");
        TotalLabel.Text = Loc.T("الإجمالي", "Total");
        VatLabel.Text = Loc.T("منها الضريبة", "Includes VAT");
        PaymentLabel.Text = Loc.T("طريقة الدفع", "Payment");
        PaidLabel.Text = Loc.T("المدفوع نقداً", "Cash received");
        CheckoutButton.Content = Loc.T("إتمام البيع", "Complete sale");
        PrintLastButton.Content = Loc.T("طباعة آخر إيصال", "Print last receipt");
        NewCustomerButton.Content = Loc.T("عميل جديد", "New customer");
        NoteLabel.Text = Loc.T("ملاحظة الفاتورة", "Invoice note");
        LineEditButton.Content = Loc.T("تعديل", "Edit");
        HoldButton.Content = Loc.T("تعليق الفاتورة", "Hold invoice");
        HeldButton.Content = Loc.T("الفواتير المعلقة", "Held invoices");
        SplitRestLabel.Text = "";
        SplitHint.Text = Loc.T("المتبقي يُحسب تلقائياً على الدفع النقدي.", "Any remainder is charged to cash automatically.");
        BuildSplitPanel();
        ReloadPaymentLabels();
        PopulateCustomers();
        UpdateTotals();
        Loaded += async (_, _) =>
        {
            if (_session.Products.Count == 0)
            {
                try { await _session.ReloadProductsAsync(); }
                catch (Exception ex) { ShowErr(ex.Message); }
            }
            FilterProducts();
            SearchBox.Focus();
        };
        SearchBox.TextChanged += (_, _) => FilterProducts();
    }

    private void PopulateCustomers(int? selectId = null)
    {
        var options = new List<CustomerOption> { new() { Id = null, Display = Loc.T("عميل نقدي", "Walk-in customer") } };
        options.AddRange(_session.Customers.Select((c) => new CustomerOption { Id = c.Id, Display = string.IsNullOrWhiteSpace(c.Phone) ? c.Name : $"{c.Name} - {c.Phone}" }));
        CustomerBox.ItemsSource = options;
        var index = selectId is int id ? options.FindIndex((o) => o.Id == id) : 0;
        CustomerBox.SelectedIndex = Math.Max(0, index);
    }

    private async void NewCustomer_Click(object sender, RoutedEventArgs e)
    {
        ShowErr("");
        var name = InputDialog.Show(Window.GetWindow(this), Loc.T("اسم العميل", "Customer name"), "");
        if (string.IsNullOrWhiteSpace(name)) return;
        var phone = InputDialog.Show(Window.GetWindow(this), Loc.T("رقم الهاتف (اختياري)", "Phone number (optional)"), "") ?? "";
        try
        {
            var result = await _session.Api.PostAsync<JsonElement>("/api/customers", new { name = name.Trim(), phone = phone.Trim() });
            await _session.ReloadAsync(false);
            int? newId = null;
            if (result.TryGetProperty("customer", out var customer) && customer.TryGetProperty("id", out var idProp) && idProp.TryGetInt32(out var id)) newId = id;
            PopulateCustomers(newId);
        }
        catch (Exception ex) { ShowErr(ex.Message); }
    }

    private void BuildSplitPanel()
    {
        var labels = new[] { Loc.T("نقداً", "Cash"), Loc.T("بطاقة", "Card"), "mada", Loc.T("تحويل", "Transfer") };
        for (var i = 0; i < SplitMethods.Length; i++)
        {
            var method = SplitMethods[i];
            var row = new DockPanel { Margin = new Thickness(0, 0, 0, 4) };
            var label = new TextBlock { Text = labels[i], VerticalAlignment = VerticalAlignment.Center, Width = 78 };
            DockPanel.SetDock(label, Dock.Left);
            var box = new TextBox { Width = 110, FlowDirection = FlowDirection.LeftToRight };
            DockPanel.SetDock(box, Dock.Right);
            box.TextChanged += (_, _) => UpdateSplitRest();
            var fill = Ui.Button("=", "LineButton", (_, _) => FillSplit(method), 0);
            fill.Width = 28;
            fill.Padding = new Thickness(0);
            fill.Margin = new Thickness(4, 0, 4, 0);
            fill.ToolTip = Loc.T("تعبئة المتبقي", "Fill remainder");
            DockPanel.SetDock(fill, Dock.Right);
            row.Children.Add(label);
            row.Children.Add(fill);
            row.Children.Add(box);
            SplitRows.Children.Add(row);
            _splitBoxes[method] = box;
        }
    }

    private long SplitAmount(string method)
    {
        if (!_splitBoxes.TryGetValue(method, out var box)) return 0;
        var text = box.Text.Trim();
        if (text.Length == 0) return 0;
        if (!decimal.TryParse(text.Replace(',', '.'), NumberStyles.Number, CultureInfo.InvariantCulture, out var value) || value <= 0) return 0;
        return (long)Math.Round(value * 100, MidpointRounding.AwayFromZero);
    }

    private List<(string Method, long Amount)> SplitPayments(long total)
    {
        var list = SplitMethods.Select((m) => (Method: m, Amount: SplitAmount(m))).Where((p) => p.Amount > 0).ToList();
        var rest = Math.Max(0, total - list.Sum((p) => p.Amount));
        if (rest > 0)
        {
            var cashIndex = list.FindIndex((p) => p.Method == "cash");
            if (cashIndex >= 0) list[cashIndex] = ("cash", list[cashIndex].Amount + rest);
            else list.Insert(0, ("cash", rest));
        }
        return list;
    }

    private void FillSplit(string method)
    {
        if (!_splitBoxes.TryGetValue(method, out var box)) return;
        var total = CalcTotals().Total;
        var others = SplitMethods.Where((m) => m != method).Sum(SplitAmount);
        var amount = Math.Max(0, total - others);
        box.Text = amount > 0 ? (amount / 100m).ToString("0.00", CultureInfo.InvariantCulture) : "";
        UpdateSplitRest();
    }

    private void UpdateSplitRest()
    {
        var total = CalcTotals().Total;
        var entered = SplitMethods.Sum(SplitAmount);
        var rest = Math.Max(0, total - entered);
        var over = Math.Max(0, entered - total);
        SplitRestLabel.Text = over > 0 ? Loc.T("الباقي", "Change") : Loc.T("المتبقي", "Remaining");
        SplitRestText.Text = _session.FormatMoney(over > 0 ? over : rest);
    }

    private void ClearSplit()
    {
        foreach (var box in _splitBoxes.Values) box.Text = "";
        UpdateSplitRest();
    }

    private void ReloadPaymentLabels()
    {
        if (PaymentBox.Items.Count < 6) return;
        var selected = SelectedPayment();
        var labels = new[] { Loc.T("نقداً", "Cash"), Loc.T("بطاقة", "Card"), "mada", Loc.T("تحويل", "Transfer"), Loc.T("آجل", "Credit"), Loc.T("دفع مقسم", "Split") };
        for (var i = 0; i < labels.Length && i < PaymentBox.Items.Count; i++)
            if (PaymentBox.Items[i] is ComboBoxItem item) item.Content = labels[i];
        var idx = Math.Max(0, PaymentBox.Items.Cast<ComboBoxItem>().ToList().FindIndex((i) => (i.Tag as string) == selected));
        PaymentBox.SelectedIndex = idx;
    }

    private string SelectedPayment() => (PaymentBox.SelectedItem as ComboBoxItem)?.Tag as string ?? "cash";

    private void ShowErr(string message)
    {
        ErrText.Text = message;
        ErrText.Visibility = string.IsNullOrWhiteSpace(message) ? Visibility.Collapsed : Visibility.Visible;
    }

    private void FilterProducts()
    {
        var q = SearchBox.Text.Trim().ToLowerInvariant();
        IEnumerable<Product> list = _session.Products.Where((p) => p.OnSale);
        if (q.Length > 0)
            list = list.Where((p) => $"{p.NameAr} {p.NameEn} {p.Barcode} {p.Sku} {p.VariantLabel} {p.Category}".ToLowerInvariant().Contains(q));
        _visible = list.Take(500).ToList();
        ProductGrid.ItemsSource = _visible;
        CountText.Text = _visible.Count.ToString();
    }

    private void Search_TextChanged(object sender, TextChangedEventArgs e) => FilterProducts();

    private void Search_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter) return;
        e.Handled = true;
        var code = SearchBox.Text.Trim().ToLowerInvariant();
        if (code.Length == 0) return;
        var exact = _session.Products.FirstOrDefault((p) => p.OnSale && ((!string.IsNullOrEmpty(p.Barcode) && p.Barcode.ToLowerInvariant() == code) || (!string.IsNullOrEmpty(p.Sku) && p.Sku.ToLowerInvariant() == code)));
        if (exact is null && _visible.Count == 1) exact = _visible[0];
        if (exact is null && ProductGrid.SelectedItem is Product selected) exact = selected;
        if (exact is null) { ShowErr(Loc.T("لم أجد منتجاً بهذا الاسم أو الباركود.", "No product matches that name or barcode.")); return; }
        AddToCart(exact);
        SearchBox.Text = "";
        FilterProducts();
        SearchBox.Focus();
    }

    private void ProductGrid_DoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (ProductGrid.SelectedItem is Product p) AddToCart(p);
        SearchBox.Focus();
    }

    private void ProductGrid_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter && ProductGrid.SelectedItem is Product p)
        {
            AddToCart(p);
            e.Handled = true;
        }
    }

    private void AddToCart(Product p)
    {
        ShowErr("");
        SuccessText.Text = "";
        var line = _cart.FirstOrDefault((l) => l.Product.Id == p.Id);
        if (line is not null) line.Qty = Math.Min(999, Math.Round((line.Qty + 1) * 1000) / 1000);
        else _cart.Add(new CartLine { Product = p, Qty = 1 });
        CartGrid.Items.Refresh();
        UpdateTotals();
    }

    private void SelectedLine(Action<CartLine> action)
    {
        if (CartGrid.SelectedItem is not CartLine line) { ShowErr(Loc.T("اختر منتجاً من الطلب أولاً.", "Select an item from the order first.")); return; }
        action(line);
        CartGrid.Items.Refresh();
        UpdateTotals();
    }

    private void Plus_Click(object sender, RoutedEventArgs e) => SelectedLine((l) => l.Qty = Math.Min(999, l.Qty + 1));
    private void Minus_Click(object sender, RoutedEventArgs e) => SelectedLine((l) => { if (l.Qty <= 1) _cart.Remove(l); else l.Qty = Math.Max(1, Math.Round((l.Qty - 1) * 1000) / 1000); });
    private void Remove_Click(object sender, RoutedEventArgs e) => SelectedLine((l) => _cart.Remove(l));
    private void Clear_Click(object sender, RoutedEventArgs e)
    {
        InvoiceNoteBox.Text = "";
        if (_cart.Count == 0) return;
        _cart.Clear();
        DiscountBox.Text = "";
        PaidBox.Text = "";
        ClearSplit();
        SuccessText.Text = "";
        ShowErr("");
        UpdateTotals();
    }

    private void DiscountBox_TextChanged(object sender, TextChangedEventArgs e) => UpdateTotals();

    private long DiscountHalalas()
    {
        var text = DiscountBox.Text.Trim();
        if (text.Length == 0) return 0;
        if (!decimal.TryParse(text.Replace(',', '.'), NumberStyles.Number, CultureInfo.InvariantCulture, out var value) || value <= 0) return 0;
        return (long)Math.Round(value * 100, MidpointRounding.AwayFromZero);
    }

    private (long Gross, long Discount, long Total, long Vat) CalcTotals()
    {
        var gross = _cart.Sum((l) => l.LineTotal);
        var discount = Math.Clamp(DiscountHalalas(), 0, gross);
        var total = Math.Max(0, gross - discount);
        var vatOn = _session.Settings.Store.VatEnabled;
        var taxable = _cart.Where((l) => vatOn && l.Tax > 0).Sum((l) => l.LineTotal);
        var taxableAfter = gross > 0 ? taxable - (long)Math.Round((decimal)discount * taxable / gross, MidpointRounding.AwayFromZero) : 0;
        var vat = Math.Max(0, Math.Min(total, (long)Math.Round((decimal)taxableAfter * 15 / 115, MidpointRounding.AwayFromZero)));
        return (gross, discount, total, vat);
    }

    private void UpdateTotals()
    {
        var t = CalcTotals();
        SubtotalText.Text = _session.FormatMoney(t.Gross);
        TotalText.Text = _session.FormatMoney(t.Total);
        VatText.Text = _session.FormatMoney(t.Vat);
        var payment = SelectedPayment();
        PaidRow.Visibility = payment == "cash" ? Visibility.Visible : Visibility.Collapsed;
        SplitPanel.Visibility = payment == "split" ? Visibility.Visible : Visibility.Collapsed;
        if (payment == "split") UpdateSplitRest();
        PrintLastButton.Visibility = _lastSale is null ? Visibility.Collapsed : Visibility.Visible;
    }

    private void PaymentBox_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded) return;
        UpdateTotals();
    }

    private async void Checkout_Click(object sender, RoutedEventArgs e)
    {
        await CheckoutAsync();
    }

    private async Task CheckoutAsync()
    {
        if (!CheckoutButton.IsEnabled) return;
        ShowErr("");
        SuccessText.Text = "";
        if (_cart.Count == 0) { ShowErr(Loc.T("الطلب فارغ. أضف منتجاً أولاً.", "The order is empty. Add a product first.")); return; }
        var payment = SelectedPayment();
        var customer = CustomerBox.SelectedItem as CustomerOption;
        if (payment == "credit" && customer?.Id is null)
        {
            ShowErr(Loc.T("اختر عميلاً للبيع الآجل.", "Choose a customer for a credit sale."));
            return;
        }
        var totals = CalcTotals();
        long paid = 0;
        if (payment == "cash" && !string.IsNullOrWhiteSpace(PaidBox.Text))
        {
            var paidText = PaidBox.Text.Trim().Replace(',', '.');
            if (decimal.TryParse(paidText, NumberStyles.Number, CultureInfo.InvariantCulture, out var paidValue)) paid = (long)Math.Round(paidValue * 100, MidpointRounding.AwayFromZero);
            if (paid > 0 && paid < totals.Total)
            {
                ShowErr(Loc.T($"المبلغ المدفوع أقل من الإجمالي بمقدار {_session.FormatMoney(totals.Total - paid)}.", $"The cash received is short by {_session.FormatMoney(totals.Total - paid)}."));
                return;
            }
        }
        if (payment == "split" && totals.Total > 0)
        {
            if (SplitPayments(totals.Total).Count == 0) { ShowErr(Loc.T("أدخل مبلغاً واحداً على الأقل للدفع المقسّم.", "Enter at least one amount for the split payment.")); return; }
        }
        CheckoutButton.IsEnabled = false;
        CheckoutButton.Content = Loc.T("جارٍ الحفظ...", "Saving...");
        try
        {
            var items = _cart.Select((l) => new { id = l.Product.Id, qty = l.Qty, discount = l.Discount, note = l.Note, price = l.PriceOverride }).ToList();
            var body = new Dictionary<string, object?>
            {
                ["items"] = items,
                ["discount"] = totals.Discount,
                ["payment"] = payment,
                ["cashier"] = _session.State.User?.Name ?? "",
                ["branch_id"] = _session.BranchId,
                ["client_ref"] = Guid.NewGuid().ToString(),
            };
            if (customer?.Id is int cid) body["customer_id"] = cid;
            body["note"] = InvoiceNoteBox.Text.Trim();
            if (payment == "cash" && paid > 0) body["paid"] = paid;
            if (payment == "split")
                body["payments"] = SplitPayments(totals.Total).Select((p) => new { method = p.Method, amount = p.Amount }).ToList();
            var res = await _session.Api.PostAsync<SaleDetailResponse>("/api/sales", body);
            _lastSale = res;
            _cart.Clear();
            DiscountBox.Text = "";
            PaidBox.Text = "";
            InvoiceNoteBox.Text = "";
            ClearSplit();
            CustomerBox.SelectedIndex = 0;
            CartGrid.Items.Refresh();
            UpdateTotals();
            var change = res.Sale.ChangeDue;
            SuccessText.Text = change > 0
                ? Loc.T($"تم حفظ الفاتورة {res.Sale.Number}. الباقي للعميل: {_session.FormatMoney(change)}", $"Sale {res.Sale.Number} saved. Change due: {_session.FormatMoney(change)}")
                : Loc.T($"تم حفظ الفاتورة {res.Sale.Number} بنجاح.", $"Sale {res.Sale.Number} saved.");
            try { await _session.ReloadProductsAsync(); FilterProducts(); } catch { /* sale is saved */ }
            if (_session.Settings.Receipt.AutoPrint)
            {
                if (UiPrefs.Current.PrintMode == "preview")
                    new ReceiptPreviewWindow(res, _session.Settings) { Owner = Window.GetWindow(this) }.ShowDialog();
                else
                {
                    var printErr = await ReceiptPrinting.PrintSaleAsync(Window.GetWindow(this), _session, res);
                    if (!string.IsNullOrWhiteSpace(printErr)) ShowErr(printErr);
                }
            }
        }
        catch (ApiException ex) { ShowErr(ex.Message); }
        catch (Exception ex) { ShowErr(ex.Message); }
        finally
        {
            CheckoutButton.IsEnabled = true;
            CheckoutButton.Content = Loc.T("إتمام البيع", "Complete sale");
            SearchBox.Focus();
        }
    }

    private async void PrintLast_Click(object sender, RoutedEventArgs e)
    {
        if (_lastSale is null) return;
        if (UiPrefs.Current.PrintMode == "preview")
        {
            new ReceiptPreviewWindow(_lastSale, _session.Settings) { Owner = Window.GetWindow(this) }.ShowDialog();
            return;
        }
        var err = await ReceiptPrinting.PrintSaleAsync(Window.GetWindow(this), _session, _lastSale);
        if (!string.IsNullOrWhiteSpace(err)) ShowErr(err);
    }

    private async Task<bool> HoldCurrentAsync(bool silent)
    {
        if (_cart.Count == 0) return false;
        ShowErr("");
        try
        {
            var totals = CalcTotals();
            var customer = CustomerBox.SelectedItem as CustomerOption;
            var cart = _cart.Select((l) => new
            {
                product_id = l.Product.Id, qty = l.Qty, discount = l.Discount, note = l.Note,
                price = l.Price, priceCustom = l.PriceOverride.HasValue, custom_price = l.PriceOverride,
                name_ar = l.Product.NameAr, name_en = l.Product.NameEn, list_price = l.Product.Price, tax = l.Product.Tax,
            }).ToList();
            var label = $"{_cart.Sum((l) => l.Qty):0.##} {Loc.T("أصناف", "items")} · {_session.FormatMoney(totals.Total)}";
            await _session.Api.PostAsync<JsonElement>("/api/held", new
            {
                label,
                payload = new { cart, discount = totals.Discount, customer_id = customer?.Id, payment = SelectedPayment(), note = InvoiceNoteBox.Text.Trim(), cashier = _session.State.User?.Name ?? "", split = _splitBoxes.ToDictionary((k) => k.Key, (k) => k.Value.Text.Trim()) },
                branch_id = _session.BranchId,
            });
            _cart.Clear();
            DiscountBox.Text = "";
            PaidBox.Text = "";
            InvoiceNoteBox.Text = "";
            ClearSplit();
            CustomerBox.SelectedIndex = 0;
            UpdateTotals();
            SuccessText.Text = Loc.T("تم تعليق الفاتورة. يمكنك استئنافها من الفواتير المعلقة.", "Invoice held. Resume it from Held invoices.");
            return true;
        }
        catch (Exception ex)
        {
            if (!silent) ShowErr(ex.Message);
            return false;
        }
    }

    private async void Hold_Click(object sender, RoutedEventArgs e)
    {
        if (_cart.Count == 0) { ShowErr(Loc.T("الطلب فارغ. أضف منتجاً أولاً.", "The order is empty. Add a product first.")); return; }
        await HoldCurrentAsync(false);
    }

    private async void Held_Click(object sender, RoutedEventArgs e)
    {
        ShowErr("");
        HeldResponse data;
        try { data = await _session.Api.GetAsync<HeldResponse>($"/api/held?branch={_session.BranchId}"); }
        catch (Exception ex) { ShowErr(ex.Message); return; }
        var form = new FormWindow(Window.GetWindow(this), Loc.T("الفواتير المعلقة", "Held invoices"), 640);
        form.AddHint(Loc.T("استأنف فاتورة معلقة لإكمال البيع أو احذفها.", "Resume a held invoice to finish the sale, or delete it."));
        var grid = new DataGrid { Height = 280, ItemsSource = data.Held, Margin = new Thickness(0, 0, 0, 8) };
        Ui.Col(grid, Loc.T("الفاتورة", "Invoice"), nameof(HeldItem.Summary), 1.2);
        Ui.Col(grid, Loc.T("أنشأها", "Created by"), nameof(HeldItem.Detail), 1.2);
        form.Add(grid);
        if (data.Held.Count == 0) form.AddHint(Loc.T("لا توجد فواتير معلقة.", "No held invoices."));
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 4, 0, 0) };
        var resume = Ui.Button(Loc.T("استئناف", "Resume"), "PrimaryButton", async (_, _) =>
        {
            if (grid.SelectedItem is not HeldItem h) { form.ShowError(Loc.T("اختر فاتورة معلقة أولاً.", "Select a held invoice first.")); return; }
            form.Error.Visibility = Visibility.Collapsed;
            if (_cart.Count > 0)
            {
                if (!Ui.Confirm(form, Loc.T("سيتم تعليق الفاتورة الحالية ثم استئناف الفاتورة المختارة.", "The current invoice will be held, then the selected invoice will resume."), Loc.T("استئناف فاتورة", "Resume invoice"), confirmText: Loc.T("متابعة", "Continue"))) return;
                if (!await HoldCurrentAsync(false)) return;
            }
            try { await _session.Api.DeleteAsync($"/api/held/{h.Id}?branch={_session.BranchId}"); }
            catch (Exception ex) { form.ShowError(ex.Message); return; }
            if (_session.Products.Count == 0) { try { await _session.ReloadProductsAsync(); } catch { /* shown below */ } }
            var byId = _session.Products.ToDictionary((p) => p.Id);
            var restored = new List<CartLine>();
            int? customerId = null;
            long discount = 0;
            var payment = "cash";
            var invoiceNote = "";
            try
            {
                using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(h.Payload) ? "{}" : h.Payload);
                var root = doc.RootElement;
                if (root.TryGetProperty("cart", out var cartEl) && cartEl.ValueKind == JsonValueKind.Array)
                {
                    foreach (var line in cartEl.EnumerateArray())
                    {
                        var pid = line.TryGetProperty("product_id", out var pv) && pv.ValueKind == JsonValueKind.Number ? pv.GetInt32()
                            : line.TryGetProperty("id", out var pv2) && pv2.ValueKind == JsonValueKind.Number ? pv2.GetInt32() : 0;
                        if (!byId.TryGetValue(pid, out var prod)) continue;
                        var q = line.TryGetProperty("qty", out var qv) && qv.ValueKind == JsonValueKind.Number ? qv.GetDouble() : 1;
                        var ln = new CartLine { Product = prod, Qty = Math.Max(1, Math.Round(q * 1000) / 1000) };
                        if (line.TryGetProperty("note", out var lnote) && lnote.ValueKind == JsonValueKind.String) ln.Note = lnote.GetString() ?? "";
                        if (line.TryGetProperty("priceCustom", out var lpc) && lpc.ValueKind == JsonValueKind.True && line.TryGetProperty("price", out var lprice) && lprice.ValueKind == JsonValueKind.Number)
                        {
                            var pv3 = lprice.GetInt64();
                            if (pv3 >= 0 && pv3 != prod.Price) ln.PriceOverride = pv3;
                        }
                        else if (line.TryGetProperty("custom_price", out var lcp) && lcp.ValueKind == JsonValueKind.Number) ln.PriceOverride = lcp.GetInt64();
                        restored.Add(ln);
                    }
                }
                if (root.TryGetProperty("discount", out var dv) && dv.ValueKind == JsonValueKind.Number) discount = dv.GetInt64();
                if (root.TryGetProperty("payment", out var payEl) && payEl.ValueKind == JsonValueKind.String) payment = payEl.GetString() ?? "cash";
                if (root.TryGetProperty("customer_id", out var cv) && cv.ValueKind == JsonValueKind.Number) customerId = cv.GetInt32();
                if (root.TryGetProperty("note", out var nv) && nv.ValueKind == JsonValueKind.String) invoiceNote = nv.GetString() ?? "";
                if (root.TryGetProperty("split", out var sp) && sp.ValueKind == JsonValueKind.Object)
                    foreach (var prop in sp.EnumerateObject())
                        if (_splitBoxes.TryGetValue(prop.Name, out var sbox) && prop.Value.ValueKind == JsonValueKind.String)
                            sbox.Text = prop.Value.GetString() ?? "";
            }
            catch { /* ignore malformed payload */ }
            if (payment != "split") ClearSplit();
            _cart.Clear();
            foreach (var line in restored) _cart.Add(line);
            DiscountBox.Text = discount > 0 ? Loc.Money(discount) : "";
            PaidBox.Text = "";
            InvoiceNoteBox.Text = invoiceNote;
            foreach (ComboBoxItem item in PaymentBox.Items)
                if ((item.Tag as string) == payment) { PaymentBox.SelectedItem = item; break; }
            PopulateCustomers(customerId);
            CartGrid.Items.Refresh();
            UpdateTotals();
            form.DialogResult = true;
            SuccessText.Text = Loc.T("تم استئناف الفاتورة المعلقة.", "Held invoice resumed.");
            SearchBox.Focus();
        }, 8);
        var delete = Ui.Button(Loc.T("حذف", "Delete"), "LineButton", async (_, _) =>
        {
            if (grid.SelectedItem is not HeldItem h) { form.ShowError(Loc.T("اختر فاتورة معلقة أولاً.", "Select a held invoice first.")); return; }
            if (!Ui.Confirm(form, Loc.T("حذف هذه الفاتورة المعلقة؟", "Delete this held invoice?"), Loc.T("حذف فاتورة معلقة", "Delete held invoice"), danger: true, confirmText: Loc.T("حذف", "Delete"))) return;
            try
            {
                await _session.Api.DeleteAsync($"/api/held/{h.Id}?branch={_session.BranchId}");
                data = await _session.Api.GetAsync<HeldResponse>($"/api/held?branch={_session.BranchId}");
                grid.ItemsSource = data.Held;
            }
            catch (Exception ex) { form.ShowError(ex.Message); }
        }, 8);
        var close = Ui.Button(Loc.T("إغلاق", "Close"), "LineButton", (_, _) => form.Close(), 0);
        buttons.Children.Add(resume);
        buttons.Children.Add(delete);
        buttons.Children.Add(close);
        form.Add(buttons);
        form.ShowDialog();
    }

    private void CartGrid_DoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (CartGrid.SelectedItem is CartLine line) EditLine(line);
    }

    private void LineEdit_Click(object sender, RoutedEventArgs e)
    {
        if (CartGrid.SelectedItem is not CartLine line) { ShowErr(Loc.T("اختر منتجاً من الطلب أولاً.", "Select an item from the order first.")); return; }
        EditLine(line);
    }

    private bool CanChangePrice => string.Equals(_session.State.User?.Role, "owner", StringComparison.OrdinalIgnoreCase)
        || (_session.State.User?.Permissions.Contains("sales.discount") ?? false);

    private void EditLine(CartLine line)
    {
        ShowErr("");
        var owner = Window.GetWindow(this);
        var form = new FormWindow(owner, Loc.T("تعديل الصنف", "Edit item") + " — " + line.Name, 460) { Owner = owner };
        var qty = form.AddText(Loc.T("الكمية", "Quantity"), line.Qty.ToString("0.###", CultureInfo.InvariantCulture), true);
        var price = form.AddText(Loc.T("سعر الوحدة", "Unit price"), (line.Price / 100m).ToString("0.00", CultureInfo.InvariantCulture), true);
        price.IsEnabled = CanChangePrice;
        if (!CanChangePrice) form.AddHint(Loc.T("لا تملك صلاحية تغيير السعر.", "You cannot change prices."));
        var note = form.AddText(Loc.T("ملاحظة السطر", "Line note"), line.Note);
        form.AddOkCancel(Loc.T("حفظ", "Save"), () =>
        {
            if (!double.TryParse(qty.Text.Trim().Replace(',', '.'), NumberStyles.Number, CultureInfo.InvariantCulture, out var q) || q <= 0 || q > 999)
            {
                form.ShowError(Loc.T("اكتب كمية صحيحة.", "Enter a valid quantity."));
                return Task.CompletedTask;
            }
            long? newPrice = null;
            if (CanChangePrice && !string.IsNullOrWhiteSpace(price.Text))
            {
                if (!decimal.TryParse(price.Text.Trim().Replace(',', '.'), NumberStyles.Number, CultureInfo.InvariantCulture, out var pv) || pv < 0 || pv > 1_000_000)
                {
                    form.ShowError(Loc.T("اكتب سعراً صحيحاً.", "Enter a valid price."));
                    return Task.CompletedTask;
                }
                var hl = (long)Math.Round(pv * 100, MidpointRounding.AwayFromZero);
                if (hl != line.Product.Price) newPrice = hl;
            }
            line.Qty = Math.Min(999, Math.Round(q * 1000) / 1000);
            line.PriceOverride = newPrice;
            var nt = note.Text.Trim();
            line.Note = nt.Length > 200 ? nt[..200] : nt;
            CartGrid.Items.Refresh();
            UpdateTotals();
            form.DialogResult = true;
            form.Close();
            return Task.CompletedTask;
        });
        form.ShowDialog();
        SearchBox.Focus();
    }

    private async void Pos_KeyDown(object sender, KeyEventArgs e)
    {
        var ctrl = (Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control;
        if (ctrl && e.Key == Key.Enter) { e.Handled = true; await CheckoutAsync(); return; }
        if (ctrl || (Keyboard.Modifiers & ModifierKeys.Alt) == ModifierKeys.Alt) return;
        switch (e.Key)
        {
            case Key.F1: e.Handled = true; Clear_Click(sender, e); break;
            case Key.F2: e.Handled = true; if (_cart.Count > 0) await HoldCurrentAsync(false); break;
            case Key.F3: e.Handled = true; DiscountBox.Focus(); DiscountBox.SelectAll(); break;
            case Key.F4: e.Handled = true; Held_Click(sender, e); break;
            case Key.F5: e.Handled = true; if (_lastSale is not null) PrintLast_Click(sender, e); break;
            case Key.F6: e.Handled = true; CustomerBox.Focus(); break;
            case Key.F7: e.Handled = true; PaymentBox.Focus(); break;
            case Key.F8: e.Handled = true; SearchBox.Focus(); SearchBox.SelectAll(); break;
            case Key.F9: e.Handled = true; await CheckoutAsync(); break;
        }
    }
}
