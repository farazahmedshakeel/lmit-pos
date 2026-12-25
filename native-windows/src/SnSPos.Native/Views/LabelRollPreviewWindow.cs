using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Preview of the product labels at their real printed size. Roll layout shows
/// one continuous label strip; sheet layout shows A4 pages with the same grid as printing.</summary>
public sealed class LabelRollPreviewWindow : Window
{
    private const int MaxPreviewLabels = 80;
    private const int MaxPreviewPages = 3;

    public LabelRollPreviewWindow(Window? owner, IReadOnlyList<Product> products, LabelPrefs cfg, SettingsData settings)
    {
        Title = Loc.T("معاينة الملصقات", "Label print preview");
        MinWidth = 460;
        MinHeight = 480;
        Height = 840;
        FlowDirection = Loc.Direction;
        Background = Ui.Res("Cream50");
        WindowStartupLocation = owner is null ? WindowStartupLocation.CenterScreen : WindowStartupLocation.CenterOwner;
        ShowInTaskbar = false;

        var (wMm, hMm) = LabelPrinter.Sizes.TryGetValue(cfg.Size, out var size) ? size : LabelPrinter.Sizes["50x30"];
        var wDip = PrintService.MmToDip(wMm);
        var hDip = PrintService.MmToDip(hMm);
        var copies = Math.Clamp(cfg.Copies, 1, 500);
        var total = products.Count * copies;
        var sheet = cfg.Layout == "sheet";
        var printer = !string.IsNullOrWhiteSpace(cfg.Printer) ? cfg.Printer : UiPrefs.Current.WindowsPrinter;
        Width = sheet ? Math.Min(1040, Math.Max(720, PrintService.A4Width + 170)) : Math.Min(900, Math.Max(480, wDip + 210));

        var headText = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        headText.Children.Add(new TextBlock { Text = Loc.T("معاينة الملصقات", "Label print preview"), FontSize = 18, FontWeight = FontWeights.Bold, Foreground = Ui.Res("Forest900") });
        var parts = new List<string>
        {
            $"{wMm:0.#} × {hMm:0.#} mm",
            sheet ? Loc.T("ورقة A4", "A4 sheet") : Loc.T("لفة ملصقات", "Label roll"),
            Loc.T($"{total} ملصق", $"{total} label(s)"),
        };
        if (copies > 1) parts.Add(Loc.T($"{copies} نسخة لكل صنف", $"{copies} copy per item"));
        if (!string.IsNullOrWhiteSpace(printer)) parts.Add(printer);
        headText.Children.Add(new TextBlock
        {
            Text = string.Join(" · ", parts),
            FontSize = 12,
            Foreground = Ui.Res("Muted"),
            Margin = new Thickness(0, 4, 0, 0),
            TextWrapping = TextWrapping.Wrap,
            FlowDirection = FlowDirection.LeftToRight,
        });

        var printButton = new Button { Content = Loc.T("طباعة", "Print"), Style = (Style)Application.Current.Resources["BrassButton"], MinHeight = 38, Padding = new Thickness(18, 8, 18, 8), Margin = new Thickness(0, 0, 8, 0) };
        printButton.Click += (_, _) => { DialogResult = true; Close(); };
        var cancelButton = new Button { Content = Loc.T("إلغاء", "Cancel"), Style = (Style)Application.Current.Resources["LineButton"], MinHeight = 38, Padding = new Thickness(18, 8, 18, 8) };
        cancelButton.Click += (_, _) => { DialogResult = false; Close(); };
        var actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        actions.Children.Add(printButton);
        actions.Children.Add(cancelButton);

        var topGrid = new Grid();
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        topGrid.Children.Add(headText);
        Grid.SetColumn(actions, 1);
        topGrid.Children.Add(actions);
        var top = new Border { Background = Brushes.White, BorderBrush = Ui.Res("Line"), BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(18, 12, 18, 12), Child = topGrid };

        var stageContent = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Top };
        if (sheet)
        {
            // Mirror LabelPrinter.BuildDocument sheet pages: A4 page, 24px padding, wrapped label grid.
            var contentW = PrintService.A4Width - 48;
            var contentH = PrintService.A4Height - 48;
            const double gap = 5;
            var cols = Math.Max(1, (int)Math.Floor((contentW + gap) / (wDip + gap)));
            var rows = Math.Max(1, (int)Math.Floor((contentH + gap) / (hDip + gap)));
            var perPage = cols * rows;
            var pages = (int)Math.Ceiling(total / (double)perPage);
            var shown = 0;
            for (var page = 0; page < Math.Min(pages, MaxPreviewPages); page++)
            {
                var wrap = new WrapPanel { Orientation = Orientation.Horizontal, Width = contentW, Height = contentH };
                for (var slot = 0; slot < perPage && shown < total && shown < MaxPreviewLabels; slot++, shown++)
                {
                    var product = products[(shown / copies) % products.Count];
                    var label = LabelPrinter.BuildLabel(product, cfg, settings, wDip, hDip, border: true);
                    label.Margin = new Thickness(gap / 2);
                    wrap.Children.Add(label);
                }
                stageContent.Children.Add(new Border
                {
                    Background = Brushes.White,
                    BorderBrush = Ui.Res("Line"),
                    BorderThickness = new Thickness(1),
                    Margin = new Thickness(0, 0, 0, 14),
                    Padding = new Thickness(24),
                    Child = wrap,
                });
            }
            if (pages > MaxPreviewPages || total > MaxPreviewLabels)
                stageContent.Children.Add(Note(Loc.T($"المعاينة تعرض أول {Math.Min(MaxPreviewLabels, MaxPreviewPages * perPage)} ملصق من {total}. ستُطبع جميع الملصقات.", $"Preview shows the first {Math.Min(MaxPreviewLabels, MaxPreviewPages * perPage)} of {total} labels. All labels will print.")));
        }
        else
        {
            // Mirror LabelPrinter roll: labels stacked at exact roll width, one after another.
            var strip = new StackPanel { Width = wDip, Background = Brushes.White };
            var count = Math.Min(total, MaxPreviewLabels);
            for (var i = 0; i < count; i++)
            {
                var product = products[(i / copies) % products.Count];
                var label = LabelPrinter.BuildLabel(product, cfg, settings, wDip, hDip, border: true);
                strip.Children.Add(label);
            }
            stageContent.Children.Add(new Border
            {
                Background = Brushes.White,
                BorderBrush = Ui.Res("Line"),
                BorderThickness = new Thickness(1),
                Child = strip,
                Margin = new Thickness(0, 0, 0, 12),
            });
            if (total > MaxPreviewLabels)
                stageContent.Children.Add(Note(Loc.T($"المعاينة تعرض أول {MaxPreviewLabels} ملصق من {total}. ستُطبع جميع الملصقات على اللفة.", $"Preview shows the first {MaxPreviewLabels} of {total} labels. All labels will print on the roll.")));
        }

        var stage = new Border { Background = Ui.Res("Cream100"), Padding = new Thickness(18), Child = stageContent };
        var scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, Content = stage };
        var hint = new Border
        {
            Background = Brushes.White,
            BorderBrush = Ui.Res("Line"),
            BorderThickness = new Thickness(0, 1, 0, 0),
            Padding = new Thickness(18, 8, 18, 10),
            Child = new TextBlock
            {
                Text = Loc.T("راجع المقاس والحقول والباركود. اضغط طباعة للإرسال إلى الطابعة، أو إلغاء بدون طباعة.", "Check the size, fields and barcode. Press Print to send to the printer, or Cancel without printing."),
                FontSize = 12,
                Foreground = Ui.Res("Muted"),
                TextWrapping = TextWrapping.Wrap,
            },
        };

        var root = new DockPanel();
        DockPanel.SetDock(top, Dock.Top);
        root.Children.Add(top);
        DockPanel.SetDock(hint, Dock.Bottom);
        root.Children.Add(hint);
        root.Children.Add(scroll);
        Content = root;
        if (owner is not null) Owner = owner;
        PreviewKeyDown += (_, e) => { if (e.Key == System.Windows.Input.Key.Escape) { DialogResult = false; Close(); } };
    }

    private static TextBlock Note(string text) => new()
    {
        Text = text,
        FontSize = 12,
        Foreground = Ui.Res("Muted"),
        TextWrapping = TextWrapping.Wrap,
        TextAlignment = TextAlignment.Center,
        Margin = new Thickness(0, 2, 0, 12),
        MaxWidth = 500,
        HorizontalAlignment = HorizontalAlignment.Center,
    };
}
