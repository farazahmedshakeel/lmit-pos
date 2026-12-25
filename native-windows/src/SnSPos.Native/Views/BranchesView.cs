using System.Globalization;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public sealed class BranchesView : UserControl
{
    private sealed class BranchDto
    {
        [System.Text.Json.Serialization.JsonPropertyName("branches")] public List<Branch> Branches { get; set; } = new();
    }

    private readonly AppSession _session;
    private readonly DataGrid _grid = new();
    private readonly TextBlock _status = Ui.Status();
    private List<Branch> _rows = new();
    private Window? Owner => Window.GetWindow(this);

    public BranchesView(AppSession session)
    {
        _session = session;
        FlowDirection = Loc.Direction;

        var add = Ui.Button(Loc.T("فرع جديد", "New branch"), "PrimaryButton", (_, _) => BranchForm(null), 8);
        var edit = Ui.Button(Loc.T("تعديل", "Edit"), "LineButton", (_, _) => { if (_grid.SelectedItem is Branch b) BranchForm(b); }, 8);
        var transfer = Ui.Button(Loc.T("تحويل مخزون", "Transfer stock"), "LineButton", (_, _) => _ = TransferFormAsync(), 8);
        var refresh = Ui.Button(Loc.T("تحديث", "Refresh"), "LineButton", (_, _) => _ = LoadAsync(), 8);
        var bar = new WrapPanel();
        foreach (var b in new[] { add, edit, transfer, refresh })
        {
            b.Margin = new Thickness(0, 0, 8, 4);
            bar.Children.Add(b);
        }

        Ui.Col(_grid, Loc.T("الاسم", "Name"), nameof(Branch.Name), 1.3);
        Ui.Col(_grid, Loc.T("الهاتف", "Phone"), nameof(Branch.Phone), 0.9);
        Ui.Col(_grid, Loc.T("العنوان", "Address"), nameof(Branch.Address), 1.5);
        Ui.Col(_grid, Loc.T("الحالة", "Status"), nameof(Branch.ActiveText), 0.7);
        _grid.MouseDoubleClick += (_, _) => { if (_grid.SelectedItem is Branch b) BranchForm(b); };

        var root = new DockPanel();
        var header = Ui.PageHeader(Loc.T("الفروع", "Branches"), Loc.T("إدارة فروع المتجر وتحويل المخزون بينها.", "Manage store branches and transfer stock between them."));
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
            _rows = (await _session.Api.GetAsync<BranchDto>("/api/branches")).Branches;
            _grid.ItemsSource = _rows;
            _status.Text = "";
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }

    private void BranchForm(Branch? row)
    {
        var form = new FormWindow(Owner, row is null ? Loc.T("فرع جديد", "New branch") : Loc.T("تعديل الفرع", "Edit branch"), 470);
        var name = form.AddText(Loc.T("الاسم", "Name"), row?.Name ?? "");
        var phone = form.AddText(Loc.T("الهاتف", "Phone"), row?.Phone ?? "", true);
        var address = form.AddText(Loc.T("العنوان", "Address"), row?.Address ?? "");
        var active = form.AddCheck(Loc.T("نشط", "Active"), row is null || row.Active != 0);
        form.AddOkCancel(Loc.T("حفظ", "Save"), async () =>
        {
            if (name.Text.Trim().Length == 0) throw new Exception(Loc.T("اكتب اسم الفرع.", "Enter the branch name."));
            var body = new Dictionary<string, object?>
            {
                ["name"] = name.Text.Trim(),
                ["phone"] = phone.Text.Trim(),
                ["address"] = address.Text.Trim(),
                ["active"] = active.IsChecked == true,
            };
            if (row is null) await _session.Api.PostAsync<JsonElement>("/api/branches", body);
            else await _session.Api.PutAsync<JsonElement>($"/api/branches/{row.Id}", body);
            form.DialogResult = true;
        });
        if (form.ShowDialog() == true) _ = LoadAsync();
    }

    private async Task TransferFormAsync()
    {
        if (_rows.Count == 0) { try { await LoadAsync(); } catch { /* shown below */ } }
        if (_session.Products.Count == 0)
        {
            try { await _session.ReloadProductsAsync(); }
            catch (Exception ex) { _status.Text = ex.Message; return; }
        }
        var products = _session.Products;
        if (products.Count == 0 || _rows.Count < 2)
        {
            _status.Text = Loc.T("تحتاج منتجاً وفرعين على الأقل للتحويل.", "You need at least one product and two branches to transfer.");
            return;
        }
        var form = new FormWindow(Owner, Loc.T("تحويل مخزون", "Transfer stock"), 520);
        var productOptions = products.Select((p) => (p.Id.ToString(), $"{p.DisplayName} ({p.StockText})")).ToList();
        var product = form.AddCombo(Loc.T("المنتج", "Product"), productOptions, productOptions[0].Item1);
        var branchOptions = _rows.Select((b) => (b.Id.ToString(), b.Name)).ToList();
        var from = form.AddCombo(Loc.T("من فرع", "From branch"), branchOptions, _session.BranchId.ToString());
        var other = _rows.FirstOrDefault((b) => b.Id != _session.BranchId) ?? _rows[0];
        var to = form.AddCombo(Loc.T("إلى فرع", "To branch"), branchOptions, other.Id.ToString());
        var qty = form.AddText(Loc.T("الكمية", "Qty"), "1", true);
        var note = form.AddText(Loc.T("ملاحظات", "Notes"));
        form.AddOkCancel(Loc.T("تحويل", "Transfer"), async () =>
        {
            if (!int.TryParse(FormWindow.ComboValue(product), out var pid)) throw new Exception(Loc.T("اختر منتجاً.", "Choose a product."));
            if (!int.TryParse(FormWindow.ComboValue(from), out var fromId) || !int.TryParse(FormWindow.ComboValue(to), out var toId))
                throw new Exception(Loc.T("اختر الفرعين.", "Choose both branches."));
            if (fromId == toId) throw new Exception(Loc.T("اختر فرعين مختلفين.", "Choose two different branches."));
            if (!int.TryParse(qty.Text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var q) || q <= 0)
                throw new Exception(Loc.T("اكتب كمية صحيحة.", "Enter a valid quantity."));
            await _session.Api.PostAsync<JsonElement>("/api/stock/transfer", new
            {
                product_id = pid, from_branch = fromId, to_branch = toId, qty = q, note = note.Text.Trim(),
            });
            form.DialogResult = true;
        });
        if (form.ShowDialog() == true)
        {
            try { await _session.ReloadProductsAsync(); } catch { /* list refreshes later */ }
            _status.Text = Loc.T("تم تحويل المخزون.", "Stock transferred.");
        }
    }
}
