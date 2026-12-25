using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Movable and immovable assets of the store, saved with the store account.</summary>
public sealed class AssetsView : UserControl
{
    private readonly AppSession _session;
    private readonly DataGrid _grid = new();
    private readonly TextBlock _status = Ui.Status();
    private readonly TextBlock _movableText = new() { FontSize = 18, FontWeight = FontWeights.SemiBold, FlowDirection = FlowDirection.LeftToRight };
    private readonly TextBlock _immovableText = new() { FontSize = 18, FontWeight = FontWeights.SemiBold, FlowDirection = FlowDirection.LeftToRight };
    private List<AssetItem> _rows = new();
    private Window? Owner => Window.GetWindow(this);

    public AssetsView(AppSession session)
    {
        _session = session;
        FlowDirection = Loc.Direction;

        var refresh = Ui.Button(Loc.T("تحديث", "Refresh"), "LineButton", (_, _) => _ = LoadAsync(), 8);
        var add = Ui.Button(Loc.T("أصل جديد", "New asset"), "PrimaryButton", (_, _) => AssetForm(), 8);
        var del = Ui.Button(Loc.T("حذف", "Delete"), "LineButton", async (_, _) => await DeleteAsync(), 8);
        var edit = Ui.Button(Loc.T("تعديل", "Edit"), "LineButton", (_, _) => EditSelected(), 8);
        refresh.Margin = new Thickness(0, 0, 8, 4);
        add.Margin = new Thickness(0, 0, 8, 4);
        edit.Margin = new Thickness(0, 0, 8, 4);
        del.Margin = new Thickness(0, 0, 8, 4);
        var bar = new WrapPanel();
        bar.Children.Add(refresh);
        bar.Children.Add(add);
        bar.Children.Add(edit);
        bar.Children.Add(del);

        Ui.Col(_grid, Loc.T("الاسم", "Name"), nameof(AssetItem.Name), 1.5);
        Ui.Col(_grid, Loc.T("النوع", "Type"), nameof(AssetItem.KindText), 0.8);
        Ui.Col(_grid, Loc.T("الموقع", "Location"), nameof(AssetItem.Location), 1.0);
        Ui.Col(_grid, Loc.T("القيمة الحالية", "Current value"), nameof(AssetItem.ValueText), 0.9);
        Ui.Col(_grid, Loc.T("الحالة", "Status"), nameof(AssetItem.StatusText), 0.8);

        var totals = new WrapPanel { Margin = new Thickness(0, 8, 0, 0) };
        void AddTotal(string label, TextBlock value)
        {
            totals.Children.Add(new TextBlock { Text = label + ": ", Foreground = Ui.Res("Muted"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 4, 0) });
            totals.Children.Add(new Border { Margin = new Thickness(0, 0, 22, 0), Child = value });
        }
        AddTotal(Loc.T("الأصول المتحركة", "Movable assets"), _movableText);
        AddTotal(Loc.T("الأصول الثابتة", "Immovable assets"), _immovableText);

        var topContent = new StackPanel();
        topContent.Children.Add(bar);
        topContent.Children.Add(totals);
        var root = new DockPanel();
        var header = Ui.PageHeader(Loc.T("الأصول", "Assets"), Loc.T("سجل أصول المتجر وقيمتها الحالية.", "Store assets and their current value."));
        DockPanel.SetDock(header, Dock.Top);
        root.Children.Add(header);
        var top = new Border { Style = (Style)Application.Current.Resources["Card"], Padding = new Thickness(12), Margin = new Thickness(0, 0, 0, 12), Child = topContent };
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
            var data = await _session.Api.GetAsync<AssetsResponse>($"/api/assets?branch={_session.BranchId}");
            _rows = data.Assets;
            _grid.ItemsSource = _rows;
            _movableText.Text = _session.FormatMoney(data.Totals.Movable);
            _immovableText.Text = _session.FormatMoney(data.Totals.Immovable);
            _status.Text = "";
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }

    private void EditSelected()
    {
        if (_grid.SelectedItem is not AssetItem a) { _status.Text = Loc.T("اختر أصلاً أولاً.", "Select an asset first."); return; }
        AssetForm(a);
    }

    private void AssetForm(AssetItem? existing = null)
    {
        var a = existing ?? new AssetItem { BranchId = _session.BranchId };
        var form = new FormWindow(Owner, existing is null ? Loc.T("أصل جديد", "New asset") : Loc.T("تعديل أصل", "Edit asset"), 520);
        var kind = form.AddCombo(Loc.T("نوع الأصل", "Asset type"), new[]
        {
            ("movable", Loc.T("أصول متحركة", "Movable asset")),
            ("immovable", Loc.T("أصول ثابتة", "Immovable asset")),
        }, a.Kind);
        var name = form.AddText(Loc.T("الاسم", "Name"), a.Name);
        var category = form.AddText(Loc.T("التصنيف", "Category"), a.Category);
        var serial = form.AddText(Loc.T("الرقم التسلسلي", "Serial number"), a.Serial, true);
        var location = form.AddText(Loc.T("الموقع", "Location"), a.Location);
        var purchaseDate = form.AddText(Loc.T("تاريخ الشراء", "Purchase date"), a.PurchaseDate, true);
        var cost = form.AddText(Loc.T("التكلفة", "Cost"), (a.Cost / 100.0).ToString("0.00", System.Globalization.CultureInfo.InvariantCulture), true);
        var current = form.AddText(Loc.T("القيمة الحالية", "Current value"), (a.CurrentValue / 100.0).ToString("0.00", System.Globalization.CultureInfo.InvariantCulture), true);
        var status = form.AddCombo(Loc.T("الحالة", "Status"), new[]
        {
            ("in_use", Loc.T("قيد الاستخدام", "In use")),
            ("maintenance", Loc.T("صيانة", "Maintenance")),
            ("retired", Loc.T("مستبعد", "Retired")),
            ("sold", Loc.T("مباع", "Sold")),
        }, string.IsNullOrWhiteSpace(a.Status) ? "in_use" : a.Status);
        var branches = _session.State.Branches.Select((b) => (b.Id.ToString(), b.Name)).ToList();
        if (branches.Count == 0) branches.Add(("1", Loc.T("الفرع الرئيسي", "Main branch")));
        var branch = form.AddCombo(Loc.T("الفرع", "Branch"), branches, (a.BranchId > 0 ? a.BranchId : _session.BranchId).ToString());
        var note = form.AddText(Loc.T("ملاحظات", "Notes"), a.Note);
        form.AddOkCancel(Loc.T("حفظ", "Save"), async () =>
        {
            if (name.Text.Trim().Length == 0) throw new Exception(Loc.T("اكتب اسم الأصل.", "Enter the asset name."));
            if (!Ui.TryMoney(cost.Text, out var costValue)) throw new Exception(Loc.T("اكتب تكلفة صحيحة.", "Enter a valid cost."));
            if (!Ui.TryMoney(current.Text, out var currentValue)) throw new Exception(Loc.T("اكتب قيمة حالية صحيحة.", "Enter a valid current value."));
            object body = new
            {
                kind = FormWindow.ComboValue(kind),
                name = name.Text.Trim(),
                category = category.Text.Trim(),
                serial = serial.Text.Trim(),
                location = location.Text.Trim(),
                purchase_date = purchaseDate.Text.Trim(),
                cost = costValue,
                current_value = currentValue,
                status = FormWindow.ComboValue(status),
                branch_id = int.TryParse(FormWindow.ComboValue(branch), out var bid) ? bid : _session.BranchId,
                note = note.Text.Trim(),
            };
            if (existing is null) await _session.Api.PostAsync<JsonElement>("/api/assets", body);
            else await _session.Api.PutAsync<JsonElement>($"/api/assets/{existing.Id}", body);
            form.DialogResult = true;
        });
        if (form.ShowDialog() == true) _ = LoadAsync();
    }

    private async Task DeleteAsync()
    {
        if (_grid.SelectedItem is not AssetItem a) { _status.Text = Loc.T("اختر أصلاً أولاً.", "Select an asset first."); return; }
        if (!Ui.Confirm(Window.GetWindow(this), Loc.T($"حذف الأصل \"{a.Name}\"؟", $"Delete asset \"{a.Name}\"?"),
                Loc.T("حذف أصل", "Delete asset"), danger: true, confirmText: Loc.T("حذف", "Delete"))) return;
        try
        {
            await _session.Api.DeleteAsync($"/api/assets/{a.Id}");
            await LoadAsync();
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }
}
