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
            Width = 390,
            SizeToContent = SizeToContent.Height,
            WindowStartupLocation = owner is null ? WindowStartupLocation.CenterScreen : WindowStartupLocation.CenterOwner,
            Owner = owner,
            ResizeMode = ResizeMode.NoResize,
            ShowInTaskbar = false,
            FlowDirection = Loc.Direction,
            Background = (System.Windows.Media.Brush)Application.Current.Resources["Cream50"],
        };
        var panel = new StackPanel { Margin = new Thickness(18) };
        var label = new TextBlock { Text = title, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 10) };
        var box = new TextBox { Text = initial, FlowDirection = FlowDirection.LeftToRight };
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 14, 0, 0) };
        var ok = new Button { Content = Loc.T("حفظ", "Save"), Style = (Style)Application.Current.Resources["PrimaryButton"], Margin = new Thickness(0, 0, 8, 0) };
        var cancel = new Button { Content = Loc.T("إلغاء", "Cancel"), Style = (Style)Application.Current.Resources["LineButton"] };
        string? result = null;
        ok.Click += (_, _) => { result = box.Text; window.DialogResult = true; };
        cancel.Click += (_, _) => { window.DialogResult = false; };
        box.KeyDown += (_, e) => { if (e.Key == System.Windows.Input.Key.Enter) { result = box.Text; window.DialogResult = true; } };
        buttons.Children.Add(ok);
        buttons.Children.Add(cancel);
        panel.Children.Add(label);
        panel.Children.Add(box);
        panel.Children.Add(buttons);
        window.Content = panel;
        window.Loaded += (_, _) => { box.Focus(); box.SelectAll(); };
        return window.ShowDialog() == true ? result : null;
    }
}
