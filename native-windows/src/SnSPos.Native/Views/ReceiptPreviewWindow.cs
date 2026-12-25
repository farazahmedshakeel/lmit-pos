using System.Printing;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Native receipt preview shown before printing (receipt preview mode) or from the receipt designer.</summary>
public sealed class ReceiptPreviewWindow : Window
{
    private readonly SaleDetailResponse _detail;
    private readonly SettingsData _settings;
    private readonly TextBlock _status = new() { Foreground = Ui.Res("Muted"), VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(8, 0, 0, 0) };

    public ReceiptPreviewWindow(SaleDetailResponse detail, SettingsData settings, bool showDuplicate = true)
    {
        _detail = detail;
        _settings = settings;
        var a4 = string.Equals(settings.Receipt.Width, "a4", StringComparison.OrdinalIgnoreCase);
        Title = Loc.T("معاينة الإيصال", "Receipt preview");
        Width = a4 ? 900 : 430;
        Height = a4 ? 900 : 760;
        MinWidth = 360;
        MinHeight = 420;
        FlowDirection = Loc.Direction;
        Background = Ui.Res("Cream50");
        WindowStartupLocation = WindowStartupLocation.CenterOwner;

        var doc = PrintService.BuildReceiptFor(detail, settings);
        var viewer = new FlowDocumentScrollViewer
        {
            Document = doc,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
            Background = System.Windows.Media.Brushes.White,
            Margin = new Thickness(12, 0, 12, 12),
        };
        var bar = new WrapPanel { Margin = new Thickness(12, 10, 12, 10) };
        var print = Ui.Button(Loc.T("طباعة", "Print"), "PrimaryButton", (_, _) =>
        {
            _status.Text = "";
            if (PrintService.PrintReceipt(this, _detail, _settings))
                _status.Text = Loc.T("تم إرسال الإيصال إلى الطابعة.", "Receipt sent to the printer.");
        }, 8);
        bar.Children.Add(print);
        if (showDuplicate)
        {
            bar.Children.Add(Ui.Button(Loc.T("نسخة مكررة", "Duplicate"), "LineButton", (_, _) =>
            {
                _status.Text = "";
                if (PrintService.PrintReceipt(this, _detail, _settings, duplicate: true))
                    _status.Text = Loc.T("تم إرسال النسخة المكررة إلى الطابعة.", "Duplicate sent to the printer.");
            }, 8));
        }
        bar.Children.Add(Ui.Button(Loc.T("إغلاق", "Close"), "LineButton", (_, _) => Close(), 8));
        bar.Children.Add(_status);

        var root = new DockPanel();
        DockPanel.SetDock(bar, Dock.Top);
        root.Children.Add(bar);
        root.Children.Add(viewer);
        Content = root;
    }
}
