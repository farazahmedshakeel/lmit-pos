using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Barcode label designer: size, layout, fields, live preview, item picking and native label printing.</summary>
public sealed class LabelDesignerWindow : Window
{
    private sealed class PickRow
    {
        public Product Product { get; init; } = null!;
        public CheckBox Box { get; init; } = null!;
        public TextBlock Label { get; init; } = null!;
    }

    private readonly AppSession _session;
    private readonly LabelPrefs _cfg;
    private readonly HashSet<int> _pick = new();
    private readonly List<PickRow> _rows = new();
    private readonly StackPanel _listPanel = new() { Margin = new Thickness(4) };
    private readonly Border _previewHost = new() { Background = (Brush)Application.Current.Resources["Cream100"], CornerRadius = new CornerRadius(8), Padding = new Thickness(10), MinHeight = 170, VerticalAlignment = VerticalAlignment.Top };
    private readonly TextBlock _count = new() { FontWeight = FontWeights.Bold, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 8, 0) };
    private readonly TextBlock _status = Ui.Status();
    private readonly TextBox _search = new() { Margin = new Thickness(0, 0, 0, 8) };
    private ComboBox _sizeBox = null!, _layoutBox = null!, _printerBox = null!;
    private TextBox _copiesBox = null!;
    private CheckBox _nameBox = null!, _bothBox = null!, _priceBox = null!, _barcodeBox = null!, _storeBox = null!;

    public LabelDesignerWindow(AppSession session)
    {
        _session = session;
        _cfg = UiPrefs.Current.Label;
        Title = Loc.T("مصمم ملصقات الباركود", "Barcode label designer");
        Width = 1060;
        Height = 720;
        MinWidth = 760;
        MinHeight = 520;
        FlowDirection = Loc.Direction;
        Background = Ui.Res("Cream50");
        WindowStartupLocation = WindowStartupLocation.CenterOwner;

        var body = new Grid { Margin = new Thickness(16) };
        body.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        body.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(16) });
        body.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.1, GridUnitType.Star) });

        // Left: settings and preview
        var left = new StackPanel();
        left.Children.Add(Ui.SectionTitle(Loc.T("إعدادات الملصق", "Label settings")));
        var grid = new UniformGrid { Columns = 2 };
        _sizeBox = Combo(grid, Loc.T("المقاس (مم)", "Size (mm)"), LabelPrinter.Sizes.Keys.Select((k) => (k, k)), _cfg.Size);
        _layoutBox = Combo(grid, Loc.T("الطباعة", "Output"), new[] { ("roll", Loc.T("رول ملصقات", "Label roll")), ("sheet", Loc.T("ورقة A4", "A4 sheet")) }, _cfg.Layout);
        _copiesBox = new TextBox { Text = Math.Clamp(_cfg.Copies, 1, 500).ToString(), Margin = new Thickness(0, 0, 10, 8) };
        var copiesBoxWrap = Field(Loc.T("عدد النسخ لكل صنف", "Copies per item"), _copiesBox);
        copiesBoxWrap.Margin = new Thickness(0, 0, 10, 8);
        _copiesBox.Margin = new Thickness(0);
        grid.Children.Add(copiesBoxWrap);
        var printers = new List<(string, string)> { ("", Loc.T("طابعة الإيصالات المختارة", "Selected receipt printer")) };
        foreach (var name in PrintersWindow.WindowsPrinterNames()) printers.Add((name, name));
        _printerBox = Combo(grid, Loc.T("طابعة الملصقات", "Label printer"), printers, _cfg.Printer);
        left.Children.Add(grid);

        var checks = new WrapPanel { Margin = new Thickness(0, 2, 0, 8) };
        _nameBox = Check(checks, Loc.T("اسم الصنف", "Item name"), _cfg.Name);
        _bothBox = Check(checks, Loc.T("عربي وإنجليزي معاً", "Arabic and English together"), _cfg.Both);
        _priceBox = Check(checks, Loc.T("السعر", "Price"), _cfg.Price);
        _barcodeBox = Check(checks, Loc.T("الباركود", "Barcode"), _cfg.Barcode);
        _storeBox = Check(checks, Loc.T("اسم المتجر", "Store name"), _cfg.Store);
        left.Children.Add(checks);

        _previewHost.Child = new TextBlock { Text = Loc.T("اختر صنفاً لعرض المعاينة.", "Select an item to show the preview."), Foreground = Ui.Res("Muted") };
        left.Children.Add(new TextBlock { Text = Loc.T("المعاينة", "Preview"), FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 6) });
        left.Children.Add(_previewHost);
        left.Children.Add(_status);
        Grid.SetColumn(left, 0);

        // Right: product list
        var right = new DockPanel();
        var rightTitle = new TextBlock { Text = Loc.T("اختر الأصناف", "Choose items"), FontSize = 15, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 8) };
        DockPanel.SetDock(rightTitle, Dock.Top);
        right.Children.Add(rightTitle);
        var searchPanel = new StackPanel { Margin = new Thickness(0, 0, 0, 8) };
        searchPanel.Children.Add(Ui.Label(Loc.T("بحث عن صنف", "Search items")));
        searchPanel.Children.Add(_search);
        _search.Margin = new Thickness(0);
        _search.TextChanged += (_, _) => RebuildList();
        DockPanel.SetDock(searchPanel, Dock.Top);
        right.Children.Add(searchPanel);
        var actions = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 8) };
        actions.Children.Add(Ui.Button(Loc.T("تحديد الظاهر", "Select shown"), "LineButton", (_, _) => { foreach (var r in _rows) { _pick.Add(r.Product.Id); r.Box.IsChecked = true; } UpdateCount(); UpdatePreview(); }, 6));
        actions.Children.Add(Ui.Button(Loc.T("إلغاء التحديد", "Clear"), "LineButton", (_, _) => { _pick.Clear(); foreach (var r in _rows) r.Box.IsChecked = false; UpdateCount(); UpdatePreview(); }, 6));
        actions.Children.Add(_count);
        DockPanel.SetDock(actions, Dock.Top);
        right.Children.Add(actions);
        right.Children.Add(new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, BorderBrush = Ui.Res("Line"), BorderThickness = new Thickness(1), Background = Brushes.White, Margin = new Thickness(0), Content = _listPanel });
        Grid.SetColumn(right, 2);

        body.Children.Add(new Border { Style = (Style)Application.Current.Resources["Card"], Padding = new Thickness(16), Child = left });
        body.Children.Add(new Border { Style = (Style)Application.Current.Resources["Card"], Padding = new Thickness(14), Child = right });
        var gridSep = new Border { Width = 0 };
        Grid.SetColumn(gridSep, 1);
        body.Children.Add(gridSep);

        var footer = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(16, 0, 16, 16) };
        footer.Children.Add(Ui.Button(Loc.T("طباعة الملصقات", "Print labels"), "PrimaryButton", (_, _) => PrintLabels(), 8));
        footer.Children.Add(Ui.Button(Loc.T("إغلاق", "Close"), "LineButton", (_, _) => Close(), 0));

        var root = new DockPanel();
        var header = Ui.PageHeader(Loc.T("مصمم الملصقات", "Label designer"), Loc.T("اختر الأصناف واضبط إعدادات الملصق ثم اطبعه.", "Choose items, set label options and print."), null);
        DockPanel.SetDock(header, Dock.Top);
        root.Children.Add(header);
        DockPanel.SetDock(footer, Dock.Bottom);
        root.Children.Add(footer);
        root.Children.Add(body);
        Content = root;

        _search.TextChanged += (_, _) => SaveConfig();
        foreach (var box in new[] { _nameBox, _bothBox, _priceBox, _barcodeBox, _storeBox })
            box.Checked += (_, _) => { SaveConfig(); UpdatePreview(); };
        foreach (var box in new[] { _nameBox, _bothBox, _priceBox, _barcodeBox, _storeBox })
            box.Unchecked += (_, _) => { SaveConfig(); UpdatePreview(); };
        _sizeBox.SelectionChanged += (_, _) => { SaveConfig(); UpdatePreview(); };
        _layoutBox.SelectionChanged += (_, _) => { SaveConfig(); UpdatePreview(); };
        _printerBox.SelectionChanged += (_, _) => SaveConfig();
        _copiesBox.LostFocus += (_, _) => { SaveConfig(); UpdatePreview(); };

        RebuildList();
        UpdateCount();
        UpdatePreview();
        PreviewKeyDown += (_, e) => { if (e.Key == Key.Escape) Close(); };
    }

    private static StackPanel Field(string label, UIElement control)
    {
        var panel = new StackPanel { Margin = new Thickness(0, 0, 10, 8) };
        panel.Children.Add(Ui.Label(label));
        panel.Children.Add(control);
        return panel;
    }

    private static ComboBox Combo(UniformGrid grid, string label, IEnumerable<(string Value, string Label)> options, string selected)
    {
        var box = new ComboBox();
        ComboBoxItem? chosen = null;
        foreach (var (value, text) in options)
        {
            var item = new ComboBoxItem { Content = text, Tag = value };
            box.Items.Add(item);
            if (value == selected) chosen = item;
        }
        box.SelectedItem = chosen ?? box.Items.Cast<object>().FirstOrDefault();
        var wrap = Field(label, box);
        wrap.Margin = new Thickness(0, 0, 10, 8);
        box.Margin = new Thickness(0);
        grid.Children.Add(wrap);
        return box;
    }

    private static CheckBox Check(Panel panel, string label, bool value)
    {
        var box = new CheckBox { Content = label, IsChecked = value, Margin = new Thickness(0, 0, 14, 6), VerticalContentAlignment = VerticalAlignment.Center };
        panel.Children.Add(box);
        return box;
    }

    private static string ComboValue(ComboBox box) => (box.SelectedItem as ComboBoxItem)?.Tag as string ?? "";

    private void SaveConfig()
    {
        _cfg.Size = ComboValue(_sizeBox) is string s && LabelPrinter.Sizes.ContainsKey(s) ? s : "50x30";
        _cfg.Layout = ComboValue(_layoutBox) == "sheet" ? "sheet" : "roll";
        _cfg.Copies = int.TryParse(_copiesBox.Text.Trim(), out var copies) ? Math.Clamp(copies, 1, 500) : 1;
        _cfg.Name = _nameBox.IsChecked == true;
        _cfg.Both = _bothBox.IsChecked == true;
        _cfg.Price = _priceBox.IsChecked == true;
        _cfg.Barcode = _barcodeBox.IsChecked == true;
        _cfg.Store = _storeBox.IsChecked == true;
        _cfg.Printer = ComboValue(_printerBox);
        UiPrefs.Current.Label = _cfg;
        UiPrefs.Current.Save();
    }

    private void RebuildList()
    {
        var q = _search.Text.Trim().ToLowerInvariant();
        _rows.Clear();
        _listPanel.Children.Clear();
        var products = _session.Products.Where((p) => p.Active != 0)
            .Where((p) => q.Length == 0 || $"{p.NameAr} {p.NameEn} {p.Barcode}".ToLowerInvariant().Contains(q))
            .Take(300).ToList();
        foreach (var p in products)
        {
            var box = new CheckBox { IsChecked = _pick.Contains(p.Id), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 8, 0) };
            var label = new TextBlock { Text = p.DisplayName + (string.IsNullOrWhiteSpace(p.Barcode) ? "  (" + Loc.T("بلا باركود", "no barcode") + ")" : ""), TextTrimming = TextTrimming.CharacterEllipsis, Foreground = string.IsNullOrWhiteSpace(p.Barcode) ? Ui.Res("Muted") : Ui.Res("Ink") };
            var row = new DockPanel { Margin = new Thickness(2, 4, 2, 4) };
            DockPanel.SetDock(box, Dock.Left);
            row.Children.Add(box);
            row.Children.Add(label);
            var product = p;
            box.Checked += (_, _) => { _pick.Add(product.Id); UpdateCount(); UpdatePreview(); };
            box.Unchecked += (_, _) => { _pick.Remove(product.Id); UpdateCount(); UpdatePreview(); };
            _listPanel.Children.Add(row);
            _rows.Add(new PickRow { Product = p, Box = box, Label = label });
        }
        if (_rows.Count == 0) _listPanel.Children.Add(new TextBlock { Text = Loc.T("لا توجد أصناف.", "No items."), Foreground = Ui.Res("Muted"), Margin = new Thickness(6) });
    }

    private void UpdateCount() => _count.Text = Loc.T($"{_pick.Count} محدد", $"{_pick.Count} selected");

    private void UpdatePreview()
    {
        var first = _session.Products.FirstOrDefault((p) => _pick.Contains(p.Id)) ?? _session.Products.FirstOrDefault((p) => p.Active != 0);
        if (first is null)
        {
            _previewHost.Child = new TextBlock { Text = Loc.T("لا توجد أصناف.", "No items."), Foreground = Ui.Res("Muted") };
            return;
        }
        var (wMm, hMm) = LabelPrinter.Sizes.TryGetValue(_cfg.Size, out var size) ? size : LabelPrinter.Sizes["50x30"];
        var w = PrintService.MmToDip(wMm);
        var h = PrintService.MmToDip(hMm);
        var label = LabelPrinter.BuildLabel(first, _cfg, _session.Settings, w, h, border: true);
        var viewbox = new Viewbox { Stretch = Stretch.Uniform, MaxWidth = 360, MaxHeight = 200, Child = label, HorizontalAlignment = HorizontalAlignment.Center };
        _previewHost.Child = viewbox;
    }

    private void PrintLabels()
    {
        SaveConfig();
        _status.Text = "";
        try { _status.Foreground = Ui.Res("Muted"); } catch { /* keep */ }
        var chosen = _session.Products.Where((p) => _pick.Contains(p.Id)).ToList();
        if (chosen.Count == 0)
        {
            _status.Text = Loc.T("اختر صنفاً واحداً على الأقل.", "Select at least one item.");
            _status.Foreground = Ui.Res("Danger");
            return;
        }
        if (UiPrefs.Current.ShowLabelPreview && !App.SelfTest)
        {
            var preview = new LabelRollPreviewWindow(this, chosen, _cfg, _session.Settings);
            if (preview.ShowDialog() != true)
            {
                _status.Text = Loc.T("تم إلغاء الطباعة.", "Print cancelled.");
                try { _status.Foreground = Ui.Res("Muted"); } catch { /* keep */ }
                return;
            }
        }
        if (LabelPrinter.Print(chosen, _cfg, _session.Settings, out var error))
            _status.Text = Loc.T("تم إرسال الملصقات للطباعة.", "Labels sent to the printer.");
        else
        {
            _status.Text = error;
            _status.Foreground = Ui.Res("Danger");
        }
    }
}
