using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class MainShell : UserControl
{
    private sealed class BranchOption
    {
        public int Id { get; init; }
        public string Name { get; init; } = "";
    }

    private readonly AppSession _session;
    private readonly Func<Task> _reload;
    private bool _loaded;
    private bool _branchInit;
    private string _currentKey = "dashboard";
    private readonly Dictionary<string, Button> _navButtons = new();

    public MainShell(ApiClient api, ApiState state, Func<Task> reload)
    {
        InitializeComponent();
        _session = new AppSession(api, state);
        _reload = reload;
        FlowDirection = Loc.Direction;
        EditionText.Text = App.TestEdition ? Loc.T("نسخة الاختبار", "Test edition") : "";
        EditionBadge.Visibility = App.TestEdition ? Visibility.Visible : Visibility.Collapsed;
        _navButtons["dashboard"] = NavDashboard;
        _navButtons["pos"] = NavPos;
        _navButtons["sales"] = NavSales;
        _navButtons["customers"] = NavCustomers;
        _navButtons["products"] = NavProducts;
        _navButtons["purchases"] = NavPurchases;
        _navButtons["suppliers"] = NavSuppliers;
        _navButtons["cash"] = NavCash;
        _navButtons["expenses"] = NavExpenses;
        _navButtons["assets"] = NavAssets;
        _navButtons["reports"] = NavReports;
        _navButtons["insights"] = NavInsights;
        _navButtons["employees"] = NavEmployees;
        _navButtons["branches"] = NavBranches;
        _navButtons["settings"] = NavSettings;
        _navButtons["advanced"] = NavAdvanced;
        GroupSales.Text = Loc.T("المبيعات", "Sales");
        GroupStock.Text = Loc.T("المخزون", "Stock");
        GroupMoney.Text = Loc.T("المال", "Money");
        GroupAdmin.Text = Loc.T("الإدارة", "Admin");
        NavDashboardText.Text = Loc.T("لوحة التحكم", "Dashboard");
        NavPosText.Text = Loc.T("شاشة البيع", "Sales screen");
        NavSalesText.Text = Loc.T("سجل المبيعات", "Sales history");
        NavCustomersText.Text = Loc.T("العملاء", "Customers");
        NavProductsText.Text = Loc.T("المنتجات والمخزون", "Products and stock");
        NavPurchasesText.Text = Loc.T("المشتريات", "Purchases");
        NavSuppliersText.Text = Loc.T("الموردون", "Suppliers");
        NavCashText.Text = Loc.T("الصندوق", "Cash register");
        NavExpensesText.Text = Loc.T("المصروفات", "Expenses");
        NavAssetsText.Text = Loc.T("الأصول", "Assets");
        NavReportsText.Text = Loc.T("التقارير", "Reports");
        NavInsightsText.Text = Loc.T("المركز الذكي", "Smart Center");
        NavEmployeesText.Text = Loc.T("الموظفون", "Employees");
        NavBranchesText.Text = Loc.T("الفروع", "Branches");
        NavSettingsText.Text = Loc.T("الإعدادات", "Settings");
        NavAdvancedText.Text = Loc.T("إعدادات متقدمة", "Advanced Settings");
        LangButton.Content = Loc.IsArabic ? "English" : "العربية";
        LogoutButton.Content = Loc.T("خروج", "Sign out");
        AlertsButton.Content = Loc.T("التنبيهات", "Alerts");
        QuickButton.Content = Loc.T("بحث سريع (Ctrl K)", "Quick actions (Ctrl K)");
        var canSeeAlerts = string.Equals(state.User?.Role, "owner", StringComparison.OrdinalIgnoreCase)
            || (state.User?.Permissions.Contains("reports.view") ?? false);
        AlertsButton.Visibility = canSeeAlerts ? Visibility.Visible : Visibility.Collapsed;

        _branchInit = true;
        var active = state.Branches.Where((b) => b.Active != 0).Select((b) => new BranchOption { Id = b.Id, Name = b.Name }).ToList();
        BranchBox.DisplayMemberPath = nameof(BranchOption.Name);
        BranchBox.ItemsSource = active;
        BranchBox.SelectedItem = active.FirstOrDefault((b) => b.Id == _session.BranchId) ?? active.FirstOrDefault();
        BranchBox.Visibility = active.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
        _branchInit = false;

        Loaded += OnLoaded;
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        if (_loaded) return;
        _loaded = true;
        try
        {
            await _session.ReloadAsync();
        }
        catch (Exception ex)
        {
            if (App.SelfTest) throw;
            Ui.Alert(Window.GetWindow(this), ex.Message, "SnS PoS", error: true);
            await _reload();
            return;
        }
        var user = _session.State.User;
        UserText.Text = user?.Name ?? "";
        UserRoleText.Text = user is null ? "" : Ui.RoleLabel(user.Role);
        var initials = string.IsNullOrWhiteSpace(user?.Name) ? "S" : string.Concat(user!.Name.Split(' ', StringSplitOptions.RemoveEmptyEntries).Take(2).Select((part) => char.ToUpperInvariant(part[0])));
        AvatarText.Text = initials;
        BranchText.Text = _session.BranchName;
        ShowPage("dashboard");
    }

    internal void ShowPageForTest(string key) => ShowPage(key);

    private void Shell_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.K && (Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control)
        {
            e.Handled = true;
            OpenQuickPalette();
        }
    }

    private void Quick_Click(object sender, RoutedEventArgs e) => OpenQuickPalette();

    private void OpenQuickPalette()
    {
        if (!_loaded) return;
        var items = new List<(string Key, string Label, string Hint)>
        {
            ("page:dashboard", Loc.T("لوحة التحكم", "Dashboard"), ""),
            ("page:pos", Loc.T("شاشة البيع", "Sales screen"), ""),
            ("page:sales", Loc.T("سجل المبيعات", "Sales history"), ""),
            ("page:customers", Loc.T("العملاء", "Customers"), ""),
            ("page:products", Loc.T("المنتجات والمخزون", "Products and stock"), ""),
            ("page:purchases", Loc.T("المشتريات", "Purchases"), ""),
            ("page:suppliers", Loc.T("الموردون", "Suppliers"), ""),
            ("page:cash", Loc.T("الصندوق", "Cash register"), ""),
            ("page:expenses", Loc.T("المصروفات", "Expenses"), ""),
            ("page:assets", Loc.T("الأصول", "Assets"), ""),
            ("page:reports", Loc.T("التقارير", "Reports"), ""),
            ("page:insights", Loc.T("المركز الذكي", "Smart Center"), ""),
            ("page:employees", Loc.T("الموظفون", "Employees"), ""),
            ("page:branches", Loc.T("الفروع", "Branches"), ""),
            ("page:settings", Loc.T("الإعدادات", "Settings"), ""),
            ("page:advanced", Loc.T("إعدادات متقدمة", "Advanced Settings"), ""),
            ("act:lang", Loc.T("تغيير اللغة", "Change language"), Loc.IsArabic ? "English" : "العربية"),
            ("act:logout", Loc.T("تسجيل الخروج", "Sign out"), ""),
        };
        var isOwner = string.Equals(_session.State.User?.Role, "owner", StringComparison.OrdinalIgnoreCase);
        var perms = _session.State.User?.Permissions ?? new List<string>();
        if (isOwner || perms.Contains("reports.view")) items.Insert(items.Count - 2, ("act:alerts", Loc.T("التنبيهات", "Alerts"), ""));
        if (isOwner || perms.Contains("settings.manage")) items.Insert(items.Count - 2, ("act:printers", Loc.T("الطابعات والأجهزة", "Printers and devices"), ""));
        var win = new QuickPaletteWindow(Window.GetWindow(this), items) { Owner = Window.GetWindow(this) };
        if (win.ShowDialog() != true || string.IsNullOrEmpty(win.Result)) return;
        var key = win.Result!;
        if (key.StartsWith("page:", StringComparison.Ordinal)) { ShowPage(key[5..]); return; }
        switch (key)
        {
            case "act:alerts": Alerts_Click(this, new RoutedEventArgs()); break;
            case "act:printers": new PrintersWindow(_session) { Owner = Window.GetWindow(this) }.ShowDialog(); break;
            case "act:lang": Lang_Click(this, new RoutedEventArgs()); break;
            case "act:logout": Logout_Click(this, new RoutedEventArgs()); break;
        }
    }

    private void Alerts_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new AlertsWindow(_session, (key) => ShowPage(key)) { Owner = Window.GetWindow(this) };
        dialog.ShowDialog();
    }

    private void Nav_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button b && b.Tag is string key) ShowPage(key);
    }

    private async void BranchBox_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_loaded || _branchInit) return;
        if (BranchBox.SelectedItem is not BranchOption b || b.Id == _session.BranchId) return;
        _session.BranchId = b.Id;
        BranchText.Text = _session.BranchName;
        try { await _session.ReloadProductsAsync(); } catch { /* page shows its own error */ }
        ShowPage(_currentKey);
    }

    private void ShowPage(string key)
    {
        try
        {
            _currentKey = key;
            BranchText.Text = _session.BranchName;
            foreach (var (navKey, button) in _navButtons)
                button.Style = (Style)Application.Current.Resources[navKey == key ? "NavActiveButton" : "NavButton"];
            switch (key)
            {
                case "pos":
                    TitleText.Text = Loc.T("شاشة البيع", "Sales screen");
                    PageHost.Content = new PosView(_session);
                    break;
                case "products":
                    TitleText.Text = Loc.T("المنتجات والمخزون", "Products and stock");
                    PageHost.Content = new ProductsView(_session);
                    break;
                case "sales":
                    TitleText.Text = Loc.T("سجل المبيعات", "Sales history");
                    PageHost.Content = new SalesView(_session);
                    break;
                case "customers":
                    TitleText.Text = Loc.T("العملاء", "Customers");
                    PageHost.Content = new PartyView(_session, true);
                    break;
                case "suppliers":
                    TitleText.Text = Loc.T("الموردون", "Suppliers");
                    PageHost.Content = new PartyView(_session, false);
                    break;
                case "purchases":
                    TitleText.Text = Loc.T("المشتريات", "Purchases");
                    PageHost.Content = new PurchasesView(_session);
                    break;
                case "cash":
                    TitleText.Text = Loc.T("الصندوق", "Cash register");
                    PageHost.Content = new CashView(_session);
                    break;
                case "expenses":
                    TitleText.Text = Loc.T("المصروفات", "Expenses");
                    PageHost.Content = new ExpensesView(_session);
                    break;
                case "assets":
                    TitleText.Text = Loc.T("الأصول", "Assets");
                    PageHost.Content = new AssetsView(_session);
                    break;
                case "reports":
                    TitleText.Text = Loc.T("التقارير", "Reports");
                    PageHost.Content = new ReportsView(_session);
                    break;
                case "insights":
                    TitleText.Text = Loc.T("المركز الذكي", "Smart Center");
                    PageHost.Content = new InsightsView(_session);
                    break;
                case "employees":
                    TitleText.Text = Loc.T("الموظفون", "Employees");
                    PageHost.Content = new EmployeesView(_session);
                    break;
                case "branches":
                    TitleText.Text = Loc.T("الفروع", "Branches");
                    PageHost.Content = new BranchesView(_session);
                    break;
                case "settings":
                    TitleText.Text = Loc.T("الإعدادات", "Settings");
                    PageHost.Content = new SettingsView(_session, _reload);
                    break;
                case "advanced":
                    TitleText.Text = Loc.T("إعدادات متقدمة", "Advanced Settings");
                    PageHost.Content = new AdvancedView(_session);
                    break;
                default:
                    TitleText.Text = Loc.T("لوحة التحكم", "Dashboard");
                    PageHost.Content = new DashboardView(_session, (next) => ShowPage(next));
                    break;
            }
        }
        catch (Exception ex)
        {
            if (App.SelfTest) throw;
            Ui.Alert(Window.GetWindow(this), ex.Message, "SnS PoS", error: true);
        }
    }

    private async void Lang_Click(object sender, RoutedEventArgs e)
    {
        Loc.SetLanguage(!Loc.IsArabic);
        await _reload();
    }

    private async void Logout_Click(object sender, RoutedEventArgs e)
    {
        try { await _session.Api.PostAsync<JsonElement>("/api/logout", new { }); }
        catch { /* session may already be gone */ }
        _session.Api.Csrf = "";
        SessionStore.Clear();
        await _reload();
    }
}
