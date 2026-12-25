using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Preview for printable documents (reports, price lists, closing reports).
/// Shows the same FlowDocument that will be printed; Print only starts after confirmation.</summary>
public sealed class DocumentPreviewWindow : Window
{
    private readonly Func<bool> _print;
    private readonly TextBlock _status = new() { Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(20, 8, 20, 10) };

    public DocumentPreviewWindow(Window? owner, string title, FlowDocument document, Func<bool> print)
    {
        _print = print;
        Title = Loc.T("معاينة الطباعة", "Print preview");
        Width = Math.Min(980, Math.Max(720, document.PageWidth + 150));
        Height = 840;
        MinWidth = 560;
        MinHeight = 500;
        FlowDirection = Loc.Direction;
        Background = Ui.Res("Cream50");
        WindowStartupLocation = owner is null ? WindowStartupLocation.CenterScreen : WindowStartupLocation.CenterOwner;
        ShowInTaskbar = false;

        var headText = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        headText.Children.Add(new TextBlock { Text = Loc.T("معاينة الطباعة", "Print preview"), FontSize = 19, FontWeight = FontWeights.Bold, Foreground = Ui.Res("Forest900") });
        headText.Children.Add(new TextBlock { Text = title, FontSize = 12.5, Foreground = Ui.Res("Muted"), Margin = new Thickness(0, 3, 0, 0), TextTrimming = TextTrimming.CharacterEllipsis });

        var printButton = new Button { Content = Loc.T("طباعة", "Print"), Style = (Style)Application.Current.Resources["BrassButton"], MinHeight = 38, Padding = new Thickness(18, 8, 18, 8), Margin = new Thickness(0, 0, 8, 0) };
        printButton.Click += (_, _) =>
        {
            _status.Foreground = Ui.Res("Muted");
            _status.Text = "";
            try
            {
                if (_print())
                {
                    DialogResult = true;
                    Close();
                }
                else
                {
                    _status.Foreground = Ui.Res("Danger");
                    _status.Text = Loc.T("لم تبدأ الطباعة. راجع الطابعة وحاول مرة أخرى.", "Printing did not start. Check the printer and try again.");
                }
            }
            catch (Exception ex)
            {
                _status.Foreground = Ui.Res("Danger");
                _status.Text = ex.Message;
            }
        };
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
        var top = new Border { Background = Brushes.White, BorderBrush = Ui.Res("Line"), BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(20, 12, 20, 12), Child = topGrid };

        var paperWidth = Math.Max(200, document.PageWidth) + 2;
        var stage = new Border { Background = Ui.Res("Cream100"), Padding = new Thickness(16) };
        var paper = new Border
        {
            Background = Brushes.White,
            BorderBrush = Ui.Res("Line"),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(2),
            Width = paperWidth,
            HorizontalAlignment = HorizontalAlignment.Center,
            Child = new FlowDocumentScrollViewer
            {
                Document = document,
                Width = paperWidth,
                BorderThickness = new Thickness(0),
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
                IsToolBarVisible = false,
                Focusable = false,
                Background = Brushes.White,
            },
        };
        stage.Child = paper;
        var stageScroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, Content = stage };

        var root = new DockPanel();
        DockPanel.SetDock(top, Dock.Top);
        root.Children.Add(top);
        DockPanel.SetDock(_status, Dock.Bottom);
        root.Children.Add(_status);
        root.Children.Add(stageScroll);
        Content = root;
        if (owner is not null) Owner = owner;
        PreviewKeyDown += (_, e) => { if (e.Key == System.Windows.Input.Key.Escape) { DialogResult = false; Close(); } };
    }
}
