using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Media;
using System.Windows.Shapes;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public static class Ui
{
    public static Brush Res(string key) => (Brush)Application.Current.Resources[key];

    public static string PayLabel(string method) => method switch
    {
        "cash" => Loc.T("نقداً", "Cash"),
        "card" => Loc.T("بطاقة", "Card"),
        "mada" => "mada",
        "transfer" => Loc.T("تحويل", "Transfer"),
        "credit" => Loc.T("آجل", "On account"),
        "split" => Loc.T("مقسم", "Split"),
        "account" => Loc.T("على الحساب", "On account"),
        "other" => Loc.T("أخرى", "Other"),
        _ => string.IsNullOrWhiteSpace(method) ? Loc.T("أخرى", "Other") : method,
    };

    public static bool TryMoney(string? text, out long halalas)
    {
        halalas = 0;
        var clean = (text ?? "").Trim().Replace(',', '.');
        if (clean.Length == 0) return true;
        if (!decimal.TryParse(clean, NumberStyles.Number, CultureInfo.InvariantCulture, out var value) || value < 0) return false;
        halalas = (long)Math.Round(value * 100, MidpointRounding.AwayFromZero);
        return true;
    }

    public static long MoneyOrZero(string? text) => TryMoney(text, out var h) ? h : 0;

    public static void Col(DataGrid grid, string header, string binding, double star = 1, double? width = null)
    {
        grid.Columns.Add(new DataGridTextColumn
        {
            Header = header,
            Binding = new Binding(binding),
            Width = width.HasValue ? new DataGridLength(width.Value) : new DataGridLength(star, DataGridLengthUnitType.Star),
        });
    }

    public static Button Button(string text, string styleKey, RoutedEventHandler click, double marginRight = 0)
    {
        var b = new Button { Content = text, Style = (Style)Application.Current.Resources[styleKey], Margin = new Thickness(0, 0, marginRight, 0) };
        b.Click += click;
        return b;
    }

    public static Border Card(UIElement child, double marginBottom = 12, double padding = 18)
        => new() { Style = (Style)Application.Current.Resources["Card"], Padding = new Thickness(padding), Margin = new Thickness(0, 0, 0, marginBottom), Child = child };

    /// <summary>Card with no inner padding, used as a frame around tables and grids.</summary>
    public static Border TableCard(UIElement child) => new()
    {
        Style = (Style)Application.Current.Resources["Card"],
        Padding = new Thickness(0),
        Child = child,
    };

    public static TextBlock Status() => new()
    {
        Foreground = Res("Muted"),
        Margin = new Thickness(0, 8, 0, 0),
        TextWrapping = TextWrapping.Wrap,
        FontSize = 12.5,
    };

    public static TextBlock SectionTitle(string text) => new()
    {
        Text = text,
        Style = (Style)Application.Current.Resources["SectionHeading"],
    };

    public static TextBlock Label(string text) => new()
    {
        Text = text,
        Style = (Style)Application.Current.Resources["FieldLabel"],
    };

    /// <summary>Page heading with a title, a short line of context and optional actions at the trailing side.</summary>
    public static FrameworkElement PageHeader(string title, string subtitle = "", UIElement? actions = null)
    {
        var grid = new Grid { Margin = new Thickness(0, 0, 0, 16) };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var text = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        text.Children.Add(new TextBlock { Text = title, Style = (Style)Application.Current.Resources["PageTitle"], TextWrapping = TextWrapping.Wrap });
        if (!string.IsNullOrWhiteSpace(subtitle))
            text.Children.Add(new TextBlock { Text = subtitle, Style = (Style)Application.Current.Resources["PageSubtitle"] });
        grid.Children.Add(text);
        if (actions is not null)
        {
            if (actions is FrameworkElement fe)
            {
                fe.Margin = new Thickness(16, 0, 0, 0);
                fe.VerticalAlignment = VerticalAlignment.Center;
            }
            Grid.SetColumn(actions, 1);
            grid.Children.Add(actions);
        }
        return grid;
    }

    /// <summary>Rounded card that holds a row of filters and actions.</summary>
    public static Border Toolbar(UIElement content, double marginBottom = 14)
        => Card(content, marginBottom, 12);

    /// <summary>Metric card with an accent bar, label and value.</summary>
    public static Border StatTile(string label, string value, string accentKey = "Forest600", double valueSize = 22, double minWidth = 150)
    {
        var stack = new StackPanel();
        stack.Children.Add(new Border { Width = 26, Height = 3, CornerRadius = new CornerRadius(2), Background = Res(accentKey), HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 0, 0, 10) });
        stack.Children.Add(new TextBlock { Text = label, Foreground = Res("Muted"), FontSize = 12.5, TextWrapping = TextWrapping.Wrap });
        stack.Children.Add(new TextBlock { Text = value, FontSize = valueSize, FontWeight = FontWeights.Bold, Foreground = Res("Forest900"), Margin = new Thickness(0, 4, 0, 0), FlowDirection = FlowDirection.LeftToRight, HorizontalAlignment = HorizontalAlignment.Left });
        return new Border
        {
            Style = (Style)Application.Current.Resources["Card"],
            Padding = new Thickness(16, 14, 16, 14),
            Margin = new Thickness(0, 0, 12, 12),
            MinWidth = minWidth,
            Child = stack,
        };
    }

    public static Border Badge(string text, string brushKey = "Forest700")
        => new()
        {
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(9, 3, 9, 3),
            VerticalAlignment = VerticalAlignment.Center,
            HorizontalAlignment = HorizontalAlignment.Left,
            Background = Res(brushKey),
            Child = new TextBlock { Text = text, FontSize = 11.5, FontWeight = FontWeights.SemiBold, Foreground = Brushes.White },
        };

    /// <summary>Small line icon built from path geometry, inherits the foreground brush.</summary>
    public static Viewbox Icon(string geometry, double size = 16, Brush? brush = null)
    {
        var path = new Path
        {
            Data = Geometry.Parse(geometry),
            Stroke = brush ?? Res("Muted"),
            StrokeThickness = 1.7,
            StrokeStartLineCap = PenLineCap.Round,
            StrokeEndLineCap = PenLineCap.Round,
            StrokeLineJoin = PenLineJoin.Round,
            Width = 20,
            Height = 20,
            Stretch = Stretch.Uniform,
        };
        return new Viewbox { Width = size, Height = size, Child = path, FlowDirection = FlowDirection.LeftToRight };
    }

    public static Window InfoWindow(Window? owner, string title, double width, double height, UIElement content)
    {
        var w = new Window
        {
            Title = title,
            Width = width,
            Height = height,
            MinWidth = 420,
            MinHeight = 300,
            Owner = owner,
            WindowStartupLocation = owner is null ? WindowStartupLocation.CenterScreen : WindowStartupLocation.CenterOwner,
            ShowInTaskbar = false,
            FlowDirection = Loc.Direction,
            Background = Res("Cream50"),
            Content = content,
        };
        return w;
    }

    // ---------- themed message dialogs ----------

    private sealed class DialogWindow : Window
    {
        public bool Accepted { get; private set; }

        public DialogWindow(Window? owner, string title, string message, bool hasCancel, string confirmText, bool danger)
        {
            Title = "SnS PoS";
            Width = 440;
            SizeToContent = SizeToContent.Height;
            MinWidth = 380;
            MaxWidth = 560;
            Owner = owner;
            WindowStartupLocation = owner is null ? WindowStartupLocation.CenterScreen : WindowStartupLocation.CenterOwner;
            ResizeMode = ResizeMode.NoResize;
            ShowInTaskbar = false;
            FlowDirection = Loc.Direction;
            Background = Res("Cream50");

            var root = new StackPanel { Margin = new Thickness(24, 22, 24, 20) };
            var head = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 12) };
            head.Children.Add(new Border
            {
                Width = 36, Height = 36, CornerRadius = new CornerRadius(10), Background = Res(danger ? "DangerSoft" : "Forest50"),
                Child = new TextBlock
                {
                    Text = danger ? "!" : "i", FontSize = 19, FontWeight = FontWeights.Bold, Foreground = Res(danger ? "Danger" : "Forest700"),
                    HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
                },
            });
            head.Children.Add(new TextBlock
            {
                Text = string.IsNullOrWhiteSpace(title) ? "SnS PoS" : title, FontSize = 17, FontWeight = FontWeights.Bold,
                Foreground = Res("Forest900"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(10, 0, 0, 0),
                TextWrapping = TextWrapping.Wrap, MaxWidth = 360,
            });
            root.Children.Add(head);
            root.Children.Add(new TextBlock { Text = message, TextWrapping = TextWrapping.Wrap, FontSize = 14, LineHeight = 22, Foreground = Res("InkSoft") });
            var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 20, 0, 0) };
            var confirm = new Button
            {
                Content = string.IsNullOrWhiteSpace(confirmText) ? Loc.T("تأكيد", "Confirm") : confirmText,
                Style = (Style)Application.Current.Resources[danger ? "DangerButton" : "PrimaryButton"],
                Margin = new Thickness(0, 0, 8, 0),
                MinWidth = 92,
            };
            confirm.Click += (_, _) => { Accepted = true; DialogResult = true; };
            buttons.Children.Add(confirm);
            if (hasCancel)
            {
                var cancel = new Button { Content = Loc.T("إلغاء", "Cancel"), Style = (Style)Application.Current.Resources["LineButton"], MinWidth = 92 };
                cancel.Click += (_, _) => { DialogResult = false; };
                buttons.Children.Add(cancel);
            }
            root.Children.Add(buttons);
            Content = root;
        }
    }

    public static bool Confirm(Window? owner, string message, string? title = null, bool danger = false, string? confirmText = null)
    {
        if (App.SelfTest) return true;
        var win = new DialogWindow(owner, title ?? Loc.T("تأكيد", "Confirm"), message, hasCancel: true,
            confirmText ?? (danger ? Loc.T("تأكيد", "Confirm") : Loc.T("متابعة", "Continue")), danger);
        return win.ShowDialog() == true && win.Accepted;
    }

    public static void Alert(Window? owner, string message, string? title = null, bool error = false)
    {
        if (App.SelfTest) return;
        var win = new DialogWindow(owner, title ?? (error ? Loc.T("خطأ", "Error") : Loc.T("تنبيه", "Notice")), message, hasCancel: false,
            Loc.T("حسناً", "OK"), error);
        win.ShowDialog();
    }

    public static string RoleLabel(string role) => role switch
    {
        "owner" => Loc.T("المالك", "Owner"),
        "manager" => Loc.T("مدير", "Manager"),
        "cashier" => Loc.T("كاشير", "Cashier"),
        "accountant" => Loc.T("محاسب", "Accountant"),
        "stock" => Loc.T("المخزون", "Stock keeper"),
        _ => role,
    };

    public static string PermLabel(string perm) => perm switch
    {
        "pos.use" => Loc.T("استخدام نقطة البيع", "Use POS"),
        "pos.discount" => Loc.T("تطبيق الخصومات", "Apply discounts"),
        "pos.price" => Loc.T("تعديل الأسعار", "Edit prices"),
        "sales.return" => Loc.T("المرتجعات", "Process returns"),
        "sales.void" => Loc.T("إلغاء الفواتير", "Void sales"),
        "products.manage" => Loc.T("إدارة المنتجات", "Manage products"),
        "inventory.transfer" => Loc.T("تحويل المخزون", "Transfer stock"),
        "purchases.manage" => Loc.T("المشتريات والموردون", "Purchases and suppliers"),
        "expenses.manage" => Loc.T("المصروفات", "Manage expenses"),
        "customers.balance" => Loc.T("أرصدة العملاء", "Customer balances"),
        "reports.view" => Loc.T("عرض التقارير", "View reports"),
        "cash.withdraw" => Loc.T("سحب النقد", "Withdraw cash"),
        "register.close" => Loc.T("إغلاق الصندوق", "Close register"),
        "register.reopen" => Loc.T("إعادة فتح الصندوق", "Reopen register"),
        "settings.manage" => Loc.T("إعدادات المتجر", "Manage settings"),
        "employees.manage" => Loc.T("إدارة الموظفين", "Manage employees"),
        "audit.view" => Loc.T("سجل النشاط", "View audit log"),
        _ => perm,
    };
}

/// <summary>A themed modal form window with a scrolling stack of fields and Save/Cancel buttons.</summary>
public sealed class FormWindow : Window
{
    private readonly StackPanel _panel = new() { Margin = new Thickness(24, 20, 24, 18) };
    private readonly StackPanel _buttons = new() { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0) };
    public TextBlock Error { get; } = new()
    {
        Style = (Style)Application.Current.Resources["ErrBox"],
        Margin = new Thickness(0, 0, 0, 12),
    };

    public FormWindow(Window? owner, string title, double width = 520)
    {
        Title = title;
        Width = width;
        SizeToContent = SizeToContent.Height;
        MaxHeight = 880;
        MinWidth = 380;
        Owner = owner;
        WindowStartupLocation = owner is null ? WindowStartupLocation.CenterScreen : WindowStartupLocation.CenterOwner;
        ShowInTaskbar = false;
        ResizeMode = ResizeMode.CanResize;
        FlowDirection = Loc.Direction;
        Background = Ui.Res("Cream50");
        _panel.Children.Add(new TextBlock
        {
            Text = title,
            FontSize = 20,
            FontWeight = FontWeights.Bold,
            Foreground = Ui.Res("Forest900"),
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 0, 0, 14),
        });
        _panel.Children.Add(Error);
        _panel.Children.Add(new Border { BorderBrush = Ui.Res("LineSoft"), BorderThickness = new Thickness(0, 1, 0, 0), Margin = new Thickness(0, 4, 0, 0), Padding = new Thickness(0, 4, 0, 0), Child = _buttons });
        Content = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, Content = _panel };
    }

    public StackPanel Panel => _panel;

    public void Add(UIElement element) => _panel.Children.Insert(_panel.Children.Count - 2, element);

    public void AddHint(string text)
    {
        Add(new TextBlock { Text = text, Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 12), FontSize = 12.5, LineHeight = 19 });
    }

    public void AddTitle(string text)
    {
        Add(new TextBlock { Text = text, FontSize = 17, FontWeight = FontWeights.Bold, Foreground = Ui.Res("Forest900"), Margin = new Thickness(0, 0, 0, 10), TextWrapping = TextWrapping.Wrap });
    }

    public TextBox AddText(string label, string value = "", bool ltr = false)
    {
        Add(Ui.Label(label));
        var box = new TextBox { Text = value, Margin = new Thickness(0, 0, 0, 12), FlowDirection = ltr ? FlowDirection.LeftToRight : FlowDirection.RightToLeft };
        Add(box);
        return box;
    }

    public PasswordBox AddPassword(string label)
    {
        Add(Ui.Label(label));
        var box = new PasswordBox { Margin = new Thickness(0, 0, 0, 12), FlowDirection = FlowDirection.LeftToRight };
        Add(box);
        return box;
    }

    public ComboBox AddCombo(string label, IEnumerable<(string Value, string Label)> options, string selected = "")
    {
        Add(Ui.Label(label));
        var box = new ComboBox { Margin = new Thickness(0, 0, 0, 12) };
        ComboBoxItem? chosen = null;
        foreach (var (value, text) in options)
        {
            var item = new ComboBoxItem { Content = text, Tag = value };
            box.Items.Add(item);
            if (value == selected) chosen = item;
        }
        box.SelectedItem = chosen ?? box.Items.Cast<object>().FirstOrDefault();
        Add(box);
        return box;
    }

    public CheckBox AddCheck(string label, bool isChecked)
    {
        var box = new CheckBox { Content = label, IsChecked = isChecked, Margin = new Thickness(0, 2, 0, 10) };
        Add(box);
        return box;
    }

    public static string ComboValue(ComboBox box) => (box.SelectedItem as ComboBoxItem)?.Tag as string ?? "";

    public void AddClose(string text)
    {
        var close = Ui.Button(text, "LineButton", (_, _) => Close(), 8);
        _buttons.Children.Add(close);
    }

    public void AddOkCancel(string okText, Func<Task> onOk, Func<bool>? validate = null)
    {
        var ok = new Button { Content = okText, Style = (Style)Application.Current.Resources["PrimaryButton"], Margin = new Thickness(0, 0, 8, 0), MinWidth = 96 };
        var cancel = new Button { Content = Loc.T("إلغاء", "Cancel"), Style = (Style)Application.Current.Resources["LineButton"], MinWidth = 96 };
        ok.IsDefault = true;
        ok.Click += async (_, _) =>
        {
            Error.Visibility = Visibility.Collapsed;
            if (validate is not null && !validate()) return;
            ok.IsEnabled = false;
            try { await onOk(); }
            catch (Exception ex) { ShowError(ex.Message); }
            finally { ok.IsEnabled = true; }
        };
        cancel.IsCancel = true;
        cancel.Click += (_, _) => Close();
        _buttons.Children.Add(ok);
        _buttons.Children.Add(cancel);
    }

    public void ShowError(string message)
    {
        Error.Text = message;
        Error.Visibility = Visibility.Visible;
    }
}
