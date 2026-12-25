using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Media;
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

    public static Border Card(UIElement child, double marginBottom = 12)
        => new() { Style = (Style)Application.Current.Resources["Card"], Margin = new Thickness(0, 0, 0, marginBottom), Child = child };

    public static TextBlock Status() => new()
    {
        Foreground = Res("Muted"),
        Margin = new Thickness(0, 8, 0, 0),
        TextWrapping = TextWrapping.Wrap,
    };

    public static TextBlock SectionTitle(string text) => new()
    {
        Text = text,
        FontSize = 17,
        FontWeight = FontWeights.Bold,
        Margin = new Thickness(0, 0, 0, 10),
    };

    public static TextBlock Label(string text) => new()
    {
        Text = text,
        Style = (Style)Application.Current.Resources["FieldLabel"],
    };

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

/// <summary>A simple modal form window with a scrolling stack of fields and Save/Cancel buttons.</summary>
public sealed class FormWindow : Window
{
    private readonly StackPanel _panel = new() { Margin = new Thickness(18) };
    private readonly StackPanel _buttons = new() { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 6, 0, 0) };
    public TextBlock Error { get; } = new()
    {
        Style = (Style)Application.Current.Resources["ErrBox"],
        Margin = new Thickness(0, 0, 0, 10),
    };

    public FormWindow(Window? owner, string title, double width = 520)
    {
        Title = title;
        Width = width;
        SizeToContent = SizeToContent.Height;
        MaxHeight = 860;
        Owner = owner;
        WindowStartupLocation = owner is null ? WindowStartupLocation.CenterScreen : WindowStartupLocation.CenterOwner;
        ShowInTaskbar = false;
        ResizeMode = ResizeMode.CanResize;
        FlowDirection = Loc.Direction;
        Background = Ui.Res("Cream50");
        _panel.Children.Add(Error);
        _panel.Children.Add(_buttons);
        Content = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = _panel };
    }

    public StackPanel Panel => _panel;

    public void Add(UIElement element) => _panel.Children.Insert(_panel.Children.Count - 2, element);

    public void AddHint(string text)
    {
        Add(new TextBlock { Text = text, Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 10), FontSize = 12.5 });
    }

    public void AddTitle(string text)
    {
        Add(new TextBlock { Text = text, FontSize = 18, FontWeight = FontWeights.Bold, Margin = new Thickness(0, 0, 0, 10), TextWrapping = TextWrapping.Wrap });
    }

    public TextBox AddText(string label, string value = "", bool ltr = false)
    {
        Add(Ui.Label(label));
        var box = new TextBox { Text = value, Margin = new Thickness(0, 0, 0, 10), FlowDirection = ltr ? FlowDirection.LeftToRight : FlowDirection.RightToLeft };
        Add(box);
        return box;
    }

    public PasswordBox AddPassword(string label)
    {
        Add(Ui.Label(label));
        var box = new PasswordBox { Margin = new Thickness(0, 0, 0, 10), FlowDirection = FlowDirection.LeftToRight };
        Add(box);
        return box;
    }

    public ComboBox AddCombo(string label, IEnumerable<(string Value, string Label)> options, string selected = "")
    {
        Add(Ui.Label(label));
        var box = new ComboBox { Margin = new Thickness(0, 0, 0, 10) };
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
        var box = new CheckBox { Content = label, IsChecked = isChecked, Margin = new Thickness(0, 0, 0, 8) };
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
        var ok = new Button { Content = okText, Style = (Style)Application.Current.Resources["PrimaryButton"], Margin = new Thickness(0, 0, 8, 0) };
        var cancel = new Button { Content = Loc.T("إلغاء", "Cancel"), Style = (Style)Application.Current.Resources["LineButton"] };
        ok.Click += async (_, _) =>
        {
            Error.Visibility = Visibility.Collapsed;
            if (validate is not null && !validate()) return;
            ok.IsEnabled = false;
            try { await onOk(); }
            catch (Exception ex) { ShowError(ex.Message); }
            finally { ok.IsEnabled = true; }
        };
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
