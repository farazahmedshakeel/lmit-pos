using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

// Quick actions palette (Ctrl K). Search a screen or action, then press Enter.
public sealed class QuickPaletteWindow : Window
{
    private sealed class Item
    {
        public string Key { get; init; } = "";
        public string Label { get; init; } = "";
        public string Hint { get; init; } = "";
        public string Display => string.IsNullOrWhiteSpace(Hint) ? Label : $"{Label}  ·  {Hint}";
    }

    private readonly List<Item> _all;
    private readonly TextBox _search = new() { FontSize = 15, Margin = new Thickness(0, 0, 0, 8) };
    private readonly ListBox _list = new() { Height = 300, BorderThickness = new Thickness(0), Background = Brushes.Transparent };
    private readonly TextBlock _empty = new() { Foreground = (Brush)Ui.Res("Muted"), Margin = new Thickness(0, 6, 0, 0), Visibility = Visibility.Collapsed };

    public string? Result { get; private set; }

    public QuickPaletteWindow(Window? owner, IEnumerable<(string Key, string Label, string Hint)> items)
    {
        _all = items.Select((i) => new Item { Key = i.Key, Label = i.Label, Hint = i.Hint }).ToList();
        Owner = owner;
        Title = Loc.T("أوامر سريعة", "Quick actions");
        Width = 520;
        SizeToContent = SizeToContent.Height;
        MaxHeight = 560;
        WindowStartupLocation = WindowStartupLocation.CenterOwner;
        ResizeMode = ResizeMode.NoResize;
        ShowInTaskbar = false;
        FlowDirection = Loc.Direction;
        Background = (Brush)Ui.Res("Cream50");
        FontFamily = new FontFamily("Segoe UI");
        Content = Build();
        Fill("");
        PreviewKeyDown += (_, e) =>
        {
            if (e.Key == Key.Escape) { e.Handled = true; Close(); }
        };
        Loaded += (_, _) => { _search.Focus(); };
    }

    private UIElement Build()
    {
        var root = new DockPanel { Margin = new Thickness(16) };
        var head = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
        var title = new TextBlock { Text = Loc.T("أوامر سريعة", "Quick actions"), FontSize = 18, FontWeight = FontWeights.Bold, Foreground = (Brush)Ui.Res("Forest900") };
        var kbd = new TextBlock { Text = "Ctrl K", Foreground = (Brush)Ui.Res("Muted"), VerticalAlignment = VerticalAlignment.Center };
        DockPanel.SetDock(kbd, Dock.Right);
        head.Children.Add(kbd);
        head.Children.Add(title);
        DockPanel.SetDock(head, Dock.Top);
        root.Children.Add(head);

        _search.MinHeight = 42;
        _search.TextChanged += (_, _) => Fill(_search.Text);
        _search.KeyDown += (_, e) =>
        {
            if (e.Key == Key.Down && _list.Items.Count > 0) { e.Handled = true; _list.SelectedIndex = 0; _list.Focus(); }
            else if (e.Key == Key.Enter) { e.Handled = true; Accept(); }
        };
        DockPanel.SetDock(_search, Dock.Top);
        root.Children.Add(_search);

        var hint = new TextBlock
        {
            Text = Loc.T("ابحث عن شاشة أو إجراء ثم اضغط Enter.", "Search for a screen or action, then press Enter."),
            Foreground = (Brush)Ui.Res("Muted"), FontSize = 11.5, Margin = new Thickness(0, 8, 0, 0), TextWrapping = TextWrapping.Wrap,
        };
        DockPanel.SetDock(hint, Dock.Bottom);
        root.Children.Add(hint);

        var emptyPanel = new StackPanel();
        emptyPanel.Children.Add(_list);
        emptyPanel.Children.Add(_empty);
        root.Children.Add(emptyPanel);

        _list.DisplayMemberPath = nameof(Item.Display);
        _list.KeyDown += (_, e) =>
        {
            if (e.Key == Key.Enter) { e.Handled = true; Accept(); }
        };
        _list.MouseDoubleClick += (_, _) => Accept();
        return new Border
        {
            Style = (Style)Application.Current.Resources["Card"],
            Padding = new Thickness(14),
            Margin = new Thickness(14),
            Child = root,
        };
    }

    private void Fill(string query)
    {
        var q = query.Trim().ToLowerInvariant();
        var items = q.Length == 0 ? _all : _all.Where((i) => (i.Label + " " + i.Hint).ToLowerInvariant().Contains(q)).ToList();
        _list.ItemsSource = items;
        _list.SelectedIndex = items.Count > 0 ? 0 : -1;
        _empty.Text = Loc.T("لا توجد نتائج", "No results");
        _empty.Visibility = items.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void Accept()
    {
        if (_list.SelectedItem is not Item selected) return;
        Result = selected.Key;
        DialogResult = true;
    }
}
