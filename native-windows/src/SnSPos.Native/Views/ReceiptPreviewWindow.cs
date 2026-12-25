using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Native receipt preview built from the same FlowDocument template that the Windows printer receives.</summary>
public sealed class ReceiptPreviewWindow : Window
{
    private readonly FlowDocumentScrollViewer _viewer = new()
    {
        Background = Brushes.White,
        BorderThickness = new Thickness(0),
        VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
        HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
        IsToolBarVisible = false,
        Focusable = false,
    };
    private readonly TextBlock _status = new() { VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(10, 0, 0, 0), FontSize = 12.5, Foreground = Ui.Res("Muted") };
    private readonly TextBlock _heading = new() { FontSize = 17, FontWeight = FontWeights.Bold, Foreground = Ui.Res("Forest900"), VerticalAlignment = VerticalAlignment.Center };
    private readonly TextBlock _sub = new() { FontSize = 12.5, Foreground = Ui.Res("Muted"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(10, 0, 0, 0), FlowDirection = FlowDirection.LeftToRight };
    private readonly TextBlock _templateInfo = new() { FontSize = 12, Foreground = Ui.Res("Forest800"), VerticalAlignment = VerticalAlignment.Center, FlowDirection = FlowDirection.LeftToRight };
    private readonly Border _paper = new()
    {
        Background = Brushes.White,
        BorderBrush = Ui.Res("Line"),
        BorderThickness = new Thickness(1),
        CornerRadius = new CornerRadius(4),
        HorizontalAlignment = HorizontalAlignment.Center,
        VerticalAlignment = VerticalAlignment.Top,
        Margin = new Thickness(0, 4, 0, 16),
    };
    private readonly Button _duplicateButton;
    private readonly Func<bool, Task<string>>? _printAction;
    private SaleDetailResponse _detail;
    private SettingsData _settings;
    private bool _duplicate;

    public ReceiptPreviewWindow(SaleDetailResponse detail, SettingsData settings, bool showDuplicate = true, Func<bool, Task<string>>? printAction = null)
    {
        _detail = detail;
        _settings = settings;
        _printAction = printAction;
        Title = Loc.T("معاينة الإيصال", "Receipt preview");
        Width = 620;
        Height = 840;
        MinWidth = 420;
        MinHeight = 480;
        FlowDirection = Loc.Direction;
        Background = Ui.Res("Cream50");
        WindowStartupLocation = WindowStartupLocation.CenterOwner;
        ShowInTaskbar = false;

        // Header bar with sale number and template details.
        var headText = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        headText.Children.Add(Ui.Icon("M5 2.5 H15 V17.5 L13 16 L11 17.5 L9 16 L7 17.5 L5 16 Z M8 6 H12 M8 9 H12 M8 12 H11", 20, Ui.Res("Forest700")));
        headText.Children.Add(new TextBlock { Text = Loc.T("معاينة الإيصال", "Receipt preview"), FontSize = 17, FontWeight = FontWeights.Bold, Foreground = Ui.Res("Forest900"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(9, 0, 0, 0) });
        headText.Children.Add(_sub);
        _heading.Visibility = Visibility.Collapsed;

        var actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        var print = new Button { Content = Loc.T("طباعة", "Print"), Style = (Style)Application.Current.Resources["PrimaryButton"], MinHeight = 36, Padding = new Thickness(14, 7, 14, 7), Margin = new Thickness(0, 0, 8, 0) };
        print.Click += (_, _) => Print(false);
        _duplicateButton = new Button { Content = Loc.T("نسخة مكررة", "Duplicate"), Style = (Style)Application.Current.Resources["LineButton"], MinHeight = 36, Padding = new Thickness(14, 7, 14, 7), Margin = new Thickness(0, 0, 8, 0), Visibility = showDuplicate ? Visibility.Visible : Visibility.Collapsed };
        _duplicateButton.Click += (_, _) => Print(true);
        var close = new Button { Content = Loc.T("إغلاق", "Close"), Style = (Style)Application.Current.Resources["LineButton"], MinHeight = 36, Padding = new Thickness(14, 7, 14, 7) };
        close.Click += (_, _) => Close();
        actions.Children.Add(print);
        actions.Children.Add(_duplicateButton);
        actions.Children.Add(close);

        var top = new Border { Background = Brushes.White, BorderBrush = Ui.Res("Line"), BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(20, 12, 20, 12) };
        var topGrid = new Grid();
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        topGrid.Children.Add(headText);
        Grid.SetColumn(actions, 1);
        topGrid.Children.Add(actions);
        top.Child = topGrid;

        // Template summary strip: paper width, language and design.
        var infoBar = new Border { Background = Ui.Res("Cream100"), Padding = new Thickness(20, 7, 20, 7) };
        var infoPanel = new StackPanel { Orientation = Orientation.Horizontal };
        infoPanel.Children.Add(new TextBlock { Text = Loc.T("القالب: ", "Template: "), FontSize = 12.5, Foreground = Ui.Res("Muted"), VerticalAlignment = VerticalAlignment.Center });
        infoPanel.Children.Add(_templateInfo);
        infoBar.Child = infoPanel;

        // Paper preview.
        _paper.Child = _viewer;
        var stage = new Border { Background = Ui.Res("Cream100"), Padding = new Thickness(16) };
        var stageScroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, Content = stage };
        stage.Child = _paper;

        var statusBar = new Border { Background = Brushes.White, BorderBrush = Ui.Res("Line"), BorderThickness = new Thickness(0, 1, 0, 0), Padding = new Thickness(20, 8, 20, 8) };
        statusBar.Child = _status;

        var root = new DockPanel();
        DockPanel.SetDock(top, Dock.Top);
        root.Children.Add(top);
        DockPanel.SetDock(infoBar, Dock.Top);
        root.Children.Add(infoBar);
        DockPanel.SetDock(statusBar, Dock.Bottom);
        root.Children.Add(statusBar);
        root.Children.Add(stageScroll);
        Content = root;

        _duplicate = false;
        UpdateReceipt(detail, settings, showDuplicate);
    }

    /// <summary>The receipt document currently shown in the preview (used by self-test).</summary>
    public FlowDocument? ReceiptDocument => _viewer.Document;

    /// <summary>Rebuilds the preview from the current sale data and receipt settings.</summary>
    public void UpdateReceipt(SaleDetailResponse detail, SettingsData settings, bool? showDuplicate = null)
    {
        _detail = detail;
        _settings = settings;
        var doc = PrintService.BuildReceiptFor(detail, settings, _duplicate);
        _viewer.Document = doc;
        var widthSetting = string.Equals(settings.Receipt.Width, "a4", StringComparison.OrdinalIgnoreCase) ? "A4" : (string.Equals(settings.Receipt.Width, "58", StringComparison.OrdinalIgnoreCase) ? "58mm" : "80mm");
        var lang = settings.Receipt.Lang == "ar" ? "AR" : settings.Receipt.Lang == "en" ? "EN" : (Loc.IsArabic ? "AR" : "EN");
        var layout = string.Equals(settings.Receipt.Layout, "modern", StringComparison.OrdinalIgnoreCase) ? Loc.T("عصري", "Modern") : Loc.T("كلاسيكي", "Classic");
        _templateInfo.Text = $"{widthSetting}  ·  {lang}  ·  {layout}  ·  {Loc.T("خط", "Font")} {settings.Receipt.Font.ToUpperInvariant()}";
        var paperWidth = Math.Max(200, doc.PageWidth) + 2;
        _paper.Width = paperWidth;
        _viewer.Width = paperWidth;
        var a4 = string.Equals(settings.Receipt.Width, "a4", StringComparison.OrdinalIgnoreCase);
        Width = a4 ? Math.Min(1000, Math.Max(720, paperWidth + 140)) : Math.Min(620, Math.Max(430, paperWidth + 120));
        _sub.Text = string.IsNullOrWhiteSpace(detail.Sale.Number) ? "" : "·  " + detail.Sale.Number;
        if (showDuplicate.HasValue) _duplicateButton.Visibility = showDuplicate.Value ? Visibility.Visible : Visibility.Collapsed;
        _status.Text = "";
        UpdateLayout();
    }

    private async void Print(bool duplicate)
    {
        _status.Foreground = Ui.Res("Muted");
        _status.Text = "";
        try
        {
            if (_printAction is not null)
            {
                var error = await _printAction(duplicate);
                if (string.IsNullOrWhiteSpace(error))
                {
                    _status.Foreground = Ui.Res("Ok");
                    _status.Text = duplicate
                        ? Loc.T("تم إرسال النسخة المكررة إلى الطابعة.", "Duplicate sent to the printer.")
                        : Loc.T("تم إرسال الإيصال إلى الطابعة.", "Receipt sent to the printer.");
                }
                else
                {
                    _status.Foreground = Ui.Res("Danger");
                    _status.Text = error;
                }
                return;
            }
            var ok = PrintService.PrintReceipt(this, _detail, _settings, duplicate);
            if (ok)
            {
                _status.Foreground = Ui.Res("Ok");
                _status.Text = duplicate
                    ? Loc.T("تم إرسال النسخة المكررة إلى الطابعة.", "Duplicate sent to the printer.")
                    : Loc.T("تم إرسال الإيصال إلى الطابعة.", "Receipt sent to the printer.");
            }
            else
            {
                _status.Foreground = Ui.Res("Danger");
                _status.Text = Loc.T("لم تبدأ الطباعة. البيع محفوظ. اختر طابعة وتأكد من تشغيلها.", "Printing did not start. The sale is safe. Check the printer and try again.");
            }
        }
        catch (Exception ex)
        {
            _status.Foreground = Ui.Res("Danger");
            _status.Text = ex.Message;
        }
    }
}
