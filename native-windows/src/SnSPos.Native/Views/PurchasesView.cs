using System.Collections.ObjectModel;
using System.Globalization;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public sealed class PurchasesView : UserControl
{
    private sealed class LineRow
    {
        public int ProductId { get; init; }
        public string Name { get; init; } = "";
        public int Qty { get; init; }
        public long Cost { get; init; }
        public string QtyText => Qty.ToString();
        public string CostText => Loc.Money(Cost);
        public string TotalText => Loc.Money(Cost * Qty);
    }

    private readonly AppSession _session;
    private readonly DataGrid _grid = new();
    private readonly TextBlock _status = Ui.Status();
    private List<Purchase> _rows = new();
    private List<Supplier> _suppliers = new();
    private Window? Owner => Window.GetWindow(this);

    public PurchasesView(AppSession session)
    {
        _session = session;
        FlowDirection = Loc.Direction;

        var add = Ui.Button(Loc.T("شراء جديد", "New purchase"), "PrimaryButton", (_, _) => _ = PurchaseFormAsync(), 8);
        var view = Ui.Button(Loc.T("عرض / دفع", "View / pay"), "LineButton", (_, _) => _ = DetailAsync(), 8);
        var refresh = Ui.Button(Loc.T("تحديث", "Refresh"), "LineButton", (_, _) => _ = LoadAsync(), 8);
        var bar = new WrapPanel();
        foreach (var b in new[] { add, view, refresh })
        {
            b.Margin = new Thickness(0, 0, 8, 4);
            bar.Children.Add(b);
        }

        Ui.Col(_grid, Loc.T("رقم الشراء", "Purchase no."), nameof(Purchase.Number), 1);
        Ui.Col(_grid, Loc.T("المورد", "Supplier"), nameof(Purchase.SupplierName), 1.4);
        Ui.Col(_grid, Loc.T("التاريخ", "Date"), nameof(Purchase.WhenText), 1.1);
        Ui.Col(_grid, Loc.T("الإجمالي", "Total"), nameof(Purchase.TotalText), 0.8);
        Ui.Col(_grid, Loc.T("المدفوع", "Paid"), nameof(Purchase.PaidText), 0.8);
        Ui.Col(_grid, Loc.T("الحالة", "Status"), nameof(Purchase.StatusText), 0.8);
        _grid.MouseDoubleClick += (_, _) => _ = DetailAsync();

        var root = new DockPanel();
        var header = Ui.PageHeader(Loc.T("المشتريات", "Purchases"), Loc.T("فواتير الشراء من الموردين ودفعاتها.", "Supplier purchase invoices and payments."));
        DockPanel.SetDock(header, Dock.Top);
        root.Children.Add(header);
        var top = new Border { Style = (Style)Application.Current.Resources["Card"], Padding = new Thickness(12), Margin = new Thickness(0, 0, 0, 12), Child = bar };
        DockPanel.SetDock(top, Dock.Top);
        root.Children.Add(top);
        DockPanel.SetDock(_status, Dock.Bottom);
        root.Children.Add(_status);
        root.Children.Add(Ui.TableCard(_grid));
        Content = root;
        Loaded += async (_, _) => await LoadAsync();
    }

    private async Task LoadAsync()
    {
        _status.Text = Loc.T("جارٍ التحميل...", "Loading...");
        try
        {
            var purchases = await _session.Api.GetAsync<PurchasesResponse>("/api/purchases?limit=100");
            var suppliers = await _session.Api.GetAsync<SuppliersResponse>("/api/suppliers");
            _suppliers = suppliers.Suppliers;
            var names = _suppliers.ToDictionary((s) => s.Id, (s) => s.Name);
            _rows = purchases.Purchases;
            foreach (var p in _rows)
                p.SupplierName = p.SupplierId is int id && names.TryGetValue(id, out var name) ? name : "-";
            _grid.ItemsSource = _rows;
            _status.Text = "";
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }

    private static TextBox LtrBox(string text) => new()
    {
        Text = text,
        FlowDirection = FlowDirection.LeftToRight,
        Margin = new Thickness(0, 0, 0, 10),
    };

    private async Task PurchaseFormAsync()
    {
        if (_suppliers.Count == 0)
        {
            try { _suppliers = (await _session.Api.GetAsync<SuppliersResponse>("/api/suppliers")).Suppliers; }
            catch { /* supplier list is optional */ }
        }
        if (_session.Products.Count == 0)
        {
            try { await _session.ReloadProductsAsync(); }
            catch (Exception ex) { _status.Text = ex.Message; return; }
        }
        var products = _session.Products;
        var form = new FormWindow(Owner, Loc.T("شراء جديد", "New purchase"), 760);
        var supplierOptions = new List<(string Value, string Label)> { ("", "-") };
        supplierOptions.AddRange(_suppliers.Select((s) => (s.Id.ToString(), s.Name)));
        var supplier = form.AddCombo(Loc.T("المورد", "Supplier"), supplierOptions, "");
        var method = form.AddCombo(Loc.T("طريقة الدفع", "Payment method"), new[]
        {
            ("cash", Loc.T("نقداً", "Cash")), ("card", Loc.T("بطاقة", "Card")), ("mada", "mada"), ("transfer", Loc.T("تحويل", "Transfer")),
        }, "cash");
        if (products.Count == 0)
        {
            form.AddHint(Loc.T("أضف منتجاً أولاً من صفحة المنتجات.", "Add a product first from the Products page."));
            form.AddClose(Loc.T("إغلاق", "Close"));
            form.ShowDialog();
            return;
        }
        var productOptions = products.Select((p) => (p.Id.ToString(), $"{p.DisplayName} ({p.StockText})")).ToList();
        var product = form.AddCombo(Loc.T("المنتج", "Product"), productOptions, productOptions[0].Item1);
        form.Add(Ui.Label(Loc.T("الكمية", "Qty")));
        var qty = LtrBox("1");
        form.Add(qty);
        form.Add(Ui.Label(Loc.T("التكلفة", "Cost")));
        var cost = LtrBox("0");
        form.Add(cost);
        void SetCost()
        {
            var id = int.TryParse(FormWindow.ComboValue(product), out var pid) ? pid : 0;
            var p = products.FirstOrDefault((x) => x.Id == id);
            if (p is not null) cost.Text = Loc.Money(p.Cost);
        }
        SetCost();
        product.SelectionChanged += (_, _) => SetCost();

        var lines = new ObservableCollection<LineRow>();
        var grid = new DataGrid { Height = 160, ItemsSource = lines, Margin = new Thickness(0, 4, 0, 8) };
        Ui.Col(grid, Loc.T("المنتج", "Product"), nameof(LineRow.Name), 1.5);
        Ui.Col(grid, Loc.T("الكمية", "Qty"), nameof(LineRow.QtyText), 0.5, 60);
        Ui.Col(grid, Loc.T("التكلفة", "Cost"), nameof(LineRow.CostText), 0.8, 90);
        Ui.Col(grid, Loc.T("الإجمالي", "Total"), nameof(LineRow.TotalText), 0.8, 95);
        form.Add(grid);

        form.Add(Ui.Label(Loc.T("الخصم", "Discount")));
        var discount = LtrBox("0");
        form.Add(discount);
        form.Add(Ui.Label(Loc.T("المدفوع", "Paid")));
        var paid = LtrBox("0");
        form.Add(paid);
        form.Add(Ui.Label(Loc.T("ملاحظات", "Notes")));
        var note = new TextBox { Margin = new Thickness(0, 0, 0, 10) };
        form.Add(note);
        var totalText = new TextBlock { FontSize = 18, FontWeight = FontWeights.Bold, FlowDirection = FlowDirection.LeftToRight, Margin = new Thickness(0, 0, 0, 8) };

        void Recalc()
        {
            var gross = lines.Sum((l) => l.Cost * l.Qty);
            var disc = Math.Min(gross, Ui.MoneyOrZero(discount.Text));
            var net = Math.Max(0, gross - disc);
            totalText.Text = Loc.T("الإجمالي: ", "Total: ") + Loc.Money(net + (long)Math.Round(net * 0.15, MidpointRounding.AwayFromZero));
        }
        discount.TextChanged += (_, _) => Recalc();

        var addLine = Ui.Button(Loc.T("إضافة سطر", "Add line"), "LineButton", (_, _) =>
        {
            form.Error.Visibility = Visibility.Collapsed;
            var pid = int.TryParse(FormWindow.ComboValue(product), out var id) ? id : 0;
            var p = products.FirstOrDefault((x) => x.Id == pid);
            if (p is null) { form.ShowError(Loc.T("اختر منتجاً.", "Choose a product.")); return; }
            if (!int.TryParse(qty.Text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var q) || q <= 0) { form.ShowError(Loc.T("اكتب كمية صحيحة.", "Enter a valid quantity.")); return; }
            if (!Ui.TryMoney(cost.Text, out var c) || c < 0) { form.ShowError(Loc.T("اكتب تكلفة صحيحة.", "Enter a valid cost.")); return; }
            lines.Add(new LineRow { ProductId = pid, Name = p.DisplayName, Qty = q, Cost = c });
            Recalc();
        }, 8);
        var removeLine = Ui.Button(Loc.T("حذف السطر", "Remove line"), "LineButton", (_, _) =>
        {
            if (grid.SelectedItem is LineRow l) { lines.Remove(l); Recalc(); }
        }, 8);
        var lineBar = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 4) };
        lineBar.Children.Add(addLine);
        lineBar.Children.Add(removeLine);
        form.Panel.Children.Insert(form.Panel.Children.IndexOf(grid), lineBar);

        form.Add(totalText);
        form.AddHint(Loc.T("إجمالي الشراء يضيف ضريبة 15% على الصافي بعد الخصم.", "The purchase total adds 15% VAT after the discount."));
        Recalc();
        form.AddOkCancel(Loc.T("حفظ", "Save"), async () =>
        {
            if (lines.Count == 0) throw new Exception(Loc.T("أضف سطراً واحداً على الأقل.", "Add at least one line."));
            if (!Ui.TryMoney(discount.Text, out var disc)) throw new Exception(Loc.T("اكتب خصماً صحيحاً.", "Enter a valid discount."));
            if (!Ui.TryMoney(paid.Text, out var paidValue)) throw new Exception(Loc.T("اكتب مبلغاً مدفوعاً صحيحاً.", "Enter a valid paid amount."));
            var sid = int.TryParse(FormWindow.ComboValue(supplier), out var spid) ? spid : (int?)null;
            await _session.Api.PostAsync<JsonElement>("/api/purchases", new
            {
                supplier_id = sid,
                payment = FormWindow.ComboValue(method),
                items = lines.Select((l) => new { product_id = l.ProductId, qty = l.Qty, cost = l.Cost }).ToList(),
                discount = disc,
                paid = paidValue,
                note = note.Text.Trim(),
                branch_id = _session.BranchId,
            });
            form.DialogResult = true;
        });
        if (form.ShowDialog() == true)
        {
            await LoadAsync();
            try { await _session.ReloadProductsAsync(); } catch { /* list stays usable */ }
        }
    }

    private async Task DetailAsync()
    {
        if (_grid.SelectedItem is not Purchase row) { _status.Text = Loc.T("اختر عملية شراء أولاً.", "Select a purchase first."); return; }
        try
        {
            var d = await _session.Api.GetAsync<PurchaseDetailResponse>($"/api/purchases/{row.Id}");
            var p = d.Purchase;
            p.SupplierName = row.SupplierName;
            var form = new FormWindow(Owner, Loc.T("تفاصيل الشراء", "Purchase details"), 660);
            form.AddTitle($"{p.Number} · {p.SupplierName}");
            form.AddHint($"{Loc.T("الإجمالي", "Total")}: {Loc.Money(p.Total)}   |   {Loc.T("المدفوع", "Paid")}: {Loc.Money(p.Paid)}   |   {p.StatusText}");
            var grid = new DataGrid { Height = 230, ItemsSource = d.Items, Margin = new Thickness(0, 0, 0, 8) };
            Ui.Col(grid, Loc.T("المنتج", "Product"), nameof(PurchaseItem.Name), 1.6);
            Ui.Col(grid, Loc.T("الكمية", "Qty"), nameof(PurchaseItem.QtyText), 0.5, 60);
            Ui.Col(grid, Loc.T("التكلفة", "Cost"), nameof(PurchaseItem.CostText), 0.8, 95);
            Ui.Col(grid, Loc.T("الإجمالي", "Total"), nameof(PurchaseItem.TotalText), 0.8, 95);
            form.Add(grid);
            if (d.Payments.Count > 0)
            {
                var payGrid = new DataGrid { Height = 110, ItemsSource = d.Payments, Margin = new Thickness(0, 0, 0, 8) };
                Ui.Col(payGrid, Loc.T("التاريخ", "Date"), nameof(PurchasePayment.WhenText), 1.2);
                Ui.Col(payGrid, Loc.T("طريقة الدفع", "Method"), nameof(PurchasePayment.MethodText), 0.9);
                Ui.Col(payGrid, Loc.T("المبلغ", "Amount"), nameof(PurchasePayment.AmountText), 0.8);
                form.Add(payGrid);
            }
            var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 4, 0, 0) };
            if (p.Total > p.Paid)
            {
                var pay = Ui.Button(Loc.T("دفع", "Pay"), "PrimaryButton", (_, _) =>
                {
                    var value = InputDialog.Show(form, Loc.T("المبلغ", "Amount") + " (" + Loc.T("المتبقي", "Due") + " " + Loc.Money(p.Total - p.Paid) + ")", Loc.Money(p.Total - p.Paid));
                    if (value is null) return;
                    if (!Ui.TryMoney(value, out var amount) || amount <= 0) { form.ShowError(Loc.T("اكتب مبلغاً صحيحاً.", "Enter a valid amount.")); return; }
                    _ = PayAsync(form, p.Id, amount);
                }, 8);
                buttons.Children.Add(pay);
            }
            var close = Ui.Button(Loc.T("إغلاق", "Close"), "LineButton", (_, _) => form.Close(), 0);
            buttons.Children.Add(close);
            form.Add(buttons);
            form.ShowDialog();
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }

    private async Task PayAsync(FormWindow form, int purchaseId, long amount)
    {
        try
        {
            await _session.Api.PostAsync<JsonElement>($"/api/purchases/{purchaseId}/payments", new { amount, method = "cash" });
            form.DialogResult = true;
            await LoadAsync();
        }
        catch (Exception ex) { form.ShowError(ex.Message); }
    }
}
