using System.Windows;
using System.Windows.Controls;

namespace SnSPos.Native.Views;

public static class InputDialog
{
    public static string? Show(Window? owner, string title, string initial = "")
    {
        var window = new Window
        {
            Title = title,
            Width = 410,
            SizeToContent = SizeToContent.Height,
            WindowStartupLocation = owner is null ? WindowStartupLocation.CenterScreen : WindowStartupLocation.CenterOwner,
            Owner = owner,
            ResizeMode = ResizeMode.NoResize,
            ShowInTaskbar = false,
            FlowDirection = Loc.Direction,
            Background = (System.Windows.Media.Brush)Application.Current.Resources["Cream50"],
        };
        var border = new Border
        {
            Style = (Style)Application.Current.Resources["Card"],
            Padding = new Thickness(20),
            Margin = new Thickness(18),
        };
        var panel = new StackPanel();
        var label = new TextBlock { Text = title, Style = (Style)Application.Current.Resources["FieldLabel"], TextWrapping = TextWrapping.Wrap };
        var box = new TextBox { Text = initial, FlowDirection = FlowDirection.LeftToRight, Margin = new Thickness(0, 2, 0, 0) };
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 16, 0, 0) };
        var ok = new Button { Content = Loc.T("حفظ", "Save"), Style = (Style)Application.Current.Resources["PrimaryButton"], Margin = new Thickness(0, 0, 8, 0), MinWidth = 92 };
        var cancel = new Button { Content = Loc.T("إلغاء", "Cancel"), Style = (Style)Application.Current.Resources["LineButton"], MinWidth = 92 };
        string? result = null;
        ok.Click += (_, _) => { result = box.Text; window.DialogResult = true; };
        cancel.Click += (_, _) => { window.DialogResult = false; };
        box.KeyDown += (_, e) => { if (e.Key == System.Windows.Input.Key.Enter) { result = box.Text; window.DialogResult = true; } };
        box.Loaded += (_, _) => { box.Focus(); box.SelectAll(); };
        buttons.Children.Add(ok);
        buttons.Children.Add(cancel);
        panel.Children.Add(label);
        panel.Children.Add(box);
        panel.Children.Add(buttons);
        border.Child = panel;
        window.Content = border;
        return window.ShowDialog() == true ? result : null;
    }
}
