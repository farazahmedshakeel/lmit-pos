using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Customers or suppliers: list, search, add, edit, archive, statement and payment.</summary>
public sealed class PartyView : UserControl
{
    private sealed class Row
    {
        public int Id { get; set; }
        public string Name { get; set; } = "";
        public string Phone { get; set; } = "";
        public string Email { get; set; } = "";
        public string Address { get; set; } = "";
        public string TaxNo { get; set; } = "";
        public string Note { get; set; } = "";
        public long Balance { get; set; }
        public long CreditLimit { get; set; }
        public int Active { get; set; } = 1;
        public string BalanceText => Loc.Money(Balance);
        public string CreditText => Loc.Money(CreditLimit);
        public string StatusText => Active != 0 ? Loc.T("نشط", "Active") : Loc.T("مؤرشف", "Archived");
    }

    private sealed class DocRow
    {
        public string Number { get; set; } = "";
        public string WhenText { get; set; } = "";
        public string TotalText { get; set; } = "";
        public string StatusText { get; set; } = "";
    }

    private readonly AppSession _session;
    private readonly bool _customers;
    private readonly TextBox _search = new() { Width = 230 };
    private readonly DataGrid _grid = new();
    private readonly TextBlock _status = Ui.Status();
    private readonly Button _editButton;
    private readonly Button _statementButton;
    private readonly Button _payButton;
    private readonly Button _toggleButton;
    private List<Row> _all = new();

    private string Kind => _customers ? "customers" : "suppliers";
    private Window? Owner => Window.GetWindow(this);

    public PartyView(AppSession session, bool customers)
    {
        _session = session;
        _customers = customers;
        FlowDirection = Loc.Direction;

        var add = Ui.Button(Loc.T(customers ? "عميل جديد" : "مورد جديد", customers ? "New customer" : "New supplier"), "PrimaryButton", (_, _) => PartyForm(null), 8);
        _editButton = Ui.Button(Loc.T("تعديل", "Edit"), "LineButton", (_, _) => { if (Selected() is Row r) PartyForm(r); }, 8);
        _statementButton = Ui.Button(Loc.T("كشف الحساب", "Statement"), "LineButton", async (_, _) => { if (Selected() is Row r) await StatementAsync(r); }, 8);
        _payButton = Ui.Button(Loc.T("دفع", "Pay"), "LineButton", async (_, _) => { if (Selected() is Row r) await PaymentAsync(r); }, 8);
        _toggleButton = Ui.Button(Loc.T("أرشفة", "Archive"), "LineButton", async (_, _) => await ToggleActiveAsync(), 8);
        var refresh = Ui.Button(Loc.T("تحديث", "Refresh"), "LineButton", (_, _) => _ = LoadAsync(), 8);

        var bar = new WrapPanel();
        bar.Children.Add(new TextBlock { Text = Loc.T("بحث", "Search"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 8, 4), Foreground = Ui.Res("Muted") });
        _search.Margin = new Thickness(0, 0, 10, 4);
        _search.TextChanged += (_, _) => Filter();
        bar.Children.Add(_search);
        bar.Children.Add(add);
        bar.Children.Add(_editButton);
        bar.Children.Add(_statementButton);
        bar.Children.Add(_payButton);
        bar.Children.Add(_toggleButton);
        bar.Children.Add(refresh);
        foreach (var child in new FrameworkElement[] { add, _editButton, _statementButton, _payButton, _toggleButton, refresh })
            child.Margin = new Thickness(0, 0, 8, 4);

        Ui.Col(_grid, Loc.T("الاسم", "Name"), nameof(Row.Name), 1.5);
        Ui.Col(_grid, Loc.T("الهاتف", "Phone"), nameof(Row.Phone), 0.9);
        Ui.Col(_grid, Loc.T("الرصيد", "Balance"), nameof(Row.BalanceText), 0.7);
        if (customers) Ui.Col(_grid, Loc.T("حد الائتمان", "Credit limit"), nameof(Row.CreditText), 0.7);
        Ui.Col(_grid, Loc.T("الحالة", "Status"), nameof(Row.StatusText), 0.6);
        _grid.MouseDoubleClick += (_, _) => { if (Selected() is Row r) PartyForm(r); };

        var root = new DockPanel();
        var header = Ui.PageHeader(
            Loc.T(customers ? "العملاء" : "الموردون", customers ? "Customers" : "Suppliers"),
            Loc.T(customers ? "بيانات العملاء وأرصدتهم وكشوف حساباتهم." : "بيانات الموردين وأرصدتهم وكشوف حساباتهم.", customers ? "Customer details, balances and statements." : "Supplier details, balances and statements."));
        DockPanel.SetDock(header, Dock.Top);
        root.Children.Add(header);
        var top = new Border { Style = (Style)Application.Current.Resources["Card"], Padding = new Thickness(12), Margin = new Thickness(0, 0, 0, 12), Child = bar };
        DockPanel.SetDock(top, Dock.Top);
        root.Children.Add(top);
        DockPanel.SetDock(_status, Dock.Bottom);
        root.Children.Add(_status);
        root.Children.Add(Ui.TableCard(_grid));
        Content = root;
        Loaded += async (_, _) => await LoadAsync();
    }

    private Row? Selected() => _grid.SelectedItem as Row;

    private async Task LoadAsync()
    {
        _status.Text = Loc.T("جارٍ التحميل...", "Loading...");
        try
        {
            if (_customers)
            {
                var data = await _session.Api.GetAsync<CustomersResponse>("/api/customers");
                _all = data.Customers.Select((c) => new Row
                {
                    Id = c.Id, Name = c.Name, Phone = c.Phone, Email = c.Email, Address = c.Address, TaxNo = c.TaxNo,
                    Note = c.Note, Balance = c.Balance, CreditLimit = c.CreditLimit, Active = c.Active,
                }).ToList();
            }
            else
            {
                var data = await _session.Api.GetAsync<SuppliersResponse>("/api/suppliers");
                _all = data.Suppliers.Select((c) => new Row
                {
                    Id = c.Id, Name = c.Name, Phone = c.Phone, Email = c.Email, Address = c.Address, TaxNo = c.TaxNo,
                    Note = c.Note, Balance = c.Balance, Active = c.Active,
                }).ToList();
            }
            Filter();
            _status.Text = "";
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }

    private void Filter()
    {
        var q = _search.Text.Trim().ToLowerInvariant();
        var list = q.Length == 0 ? _all : _all.Where((r) => $"{r.Name} {r.Phone} {r.Email}".ToLowerInvariant().Contains(q)).ToList();
        _grid.ItemsSource = list;
    }

    private void PartyForm(Row? row)
    {
        var form = new FormWindow(Owner, row is null ? Loc.T(_customers ? "عميل جديد" : "مورد جديد", _customers ? "New customer" : "New supplier") : Loc.T("تعديل", "Edit"), 500);
        var name = form.AddText(Loc.T("الاسم", "Name"), row?.Name ?? "");
        var phone = form.AddText(Loc.T("الهاتف", "Phone"), row?.Phone ?? "", true);
        var email = form.AddText(Loc.T("البريد الإلكتروني", "Email"), row?.Email ?? "", true);
        var tax = form.AddText(Loc.T("الرقم الضريبي", "Tax number"), row?.TaxNo ?? "", true);
        var address = form.AddText(Loc.T("العنوان", "Address"), row?.Address ?? "");
        var credit = _customers ? form.AddText(Loc.T("حد الائتمان", "Credit limit"), row is null || row.CreditLimit == 0 ? "" : Loc.Money(row.CreditLimit), true) : null;
        var note = form.AddText(Loc.T("ملاحظات", "Notes"), row?.Note ?? "");
        var active = form.AddCheck(Loc.T("نشط", "Active"), row is null || row.Active != 0);
        form.AddOkCancel(Loc.T("حفظ", "Save"), async () =>
        {
            if (name.Text.Trim().Length == 0) throw new Exception(Loc.T("اكتب الاسم.", "Enter the name."));
            var body = new Dictionary<string, object?>
            {
                ["name"] = name.Text.Trim(),
                ["phone"] = phone.Text.Trim(),
                ["email"] = email.Text.Trim(),
                ["tax_no"] = tax.Text.Trim(),
                ["address"] = address.Text.Trim(),
                ["note"] = note.Text.Trim(),
                ["active"] = active.IsChecked == true,
            };
            if (_customers)
            {
                if (!Ui.TryMoney(credit!.Text, out var limit)) throw new Exception(Loc.T("اكتب حد ائتمان صحيحاً.", "Enter a valid credit limit."));
                body["credit_limit"] = limit;
            }
            if (row is null) await _session.Api.PostAsync<JsonElement>($"/api/{Kind}", body);
            else await _session.Api.PutAsync<JsonElement>($"/api/{Kind}/{row.Id}", body);
            form.DialogResult = true;
        });
        if (form.ShowDialog() == true)
        {
            _ = LoadAsync();
        }
    }

    private async Task StatementAsync(Row row)
    {
        try
        {
            var root = await _session.Api.GetAsync<JsonElement>($"/api/{Kind}/{row.Id}");
            var docs = new List<DocRow>();
            var listName = _customers ? "sales" : "purchases";
            if (root.TryGetProperty(listName, out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var s in arr.EnumerateArray())
                {
                    var total = s.TryGetProperty("total", out var t) && t.ValueKind == JsonValueKind.Number ? t.GetInt64() : 0;
                    var ts = s.TryGetProperty("ts", out var tv) && tv.ValueKind == JsonValueKind.Number ? tv.GetInt64() : 0;
                    docs.Add(new DocRow
                    {
                        Number = s.TryGetProperty("number", out var n) ? n.GetString() ?? "" : "",
                        WhenText = Loc.When(ts),
                        TotalText = Loc.Money(total),
                        StatusText = s.TryGetProperty("status", out var st) ? st.GetString() ?? "" : "",
                    });
                }
            }
            var form = new FormWindow(Owner, Loc.T("كشف الحساب", "Statement"), 620);
            form.AddTitle(row.Name + " · " + Loc.T("كشف الحساب", "Statement"));
            form.AddHint($"{Loc.T("الرصيد", "Balance")}: {Loc.Money(row.Balance)}   |   {Loc.T("الهاتف", "Phone")}: {(row.Phone.Length == 0 ? "-" : row.Phone)}");
            var grid = new DataGrid { Height = 300, Margin = new Thickness(0, 0, 0, 8), ItemsSource = docs };
            Ui.Col(grid, Loc.T("الرقم", "Number"), nameof(DocRow.Number), 1);
            Ui.Col(grid, Loc.T("التاريخ", "Date"), nameof(DocRow.WhenText), 1.2);
            Ui.Col(grid, Loc.T("الإجمالي", "Total"), nameof(DocRow.TotalText), 0.8);
            Ui.Col(grid, Loc.T("الحالة", "Status"), nameof(DocRow.StatusText), 0.7);
            form.Add(grid);
            form.AddClose(Loc.T("إغلاق", "Close"));
            form.ShowDialog();
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }

    private async Task PaymentAsync(Row row)
    {
        var form = new FormWindow(Owner, Loc.T("دفع", "Payment"), 420);
        form.AddTitle(Loc.T("دفع", "Payment") + " · " + row.Name);
        form.AddHint(Loc.T("الرصيد", "Balance") + ": " + Loc.Money(row.Balance));
        var amount = form.AddText(Loc.T("المبلغ", "Amount"), row.Balance > 0 && _customers ? Loc.Money(row.Balance) : "", true);
        var method = form.AddCombo(Loc.T("طريقة الدفع", "Payment method"), new[]
        {
            ("cash", Loc.T("نقداً", "Cash")), ("card", Loc.T("بطاقة", "Card")), ("mada", "mada"), ("transfer", Loc.T("تحويل", "Transfer")),
        }, "cash");
        form.AddOkCancel(Loc.T("حفظ", "Save"), async () =>
        {
            if (!Ui.TryMoney(amount.Text, out var value) || value <= 0) throw new Exception(Loc.T("اكتب مبلغاً صحيحاً.", "Enter a valid amount."));
            await _session.Api.PostAsync<JsonElement>($"/api/{Kind}/{row.Id}/payments", new { amount = value, method = FormWindow.ComboValue(method) });
            form.DialogResult = true;
        });
        if (form.ShowDialog() == true)
        {
            await LoadAsync();
            await _session.ReloadAsync(false);
        }
    }

    private async Task ToggleActiveAsync()
    {
        if (Selected() is not Row row) { _status.Text = Loc.T("اختر صفاً أولاً.", "Select a row first."); return; }
        var archive = row.Active != 0;
        var question = archive
            ? Loc.T($"أرشفة \"{row.Name}\"؟ لن يظهر في القوائم النشطة.", $"Archive \"{row.Name}\"? It leaves active lists.")
            : Loc.T($"إعادة تنشيط \"{row.Name}\"?", $"Restore \"{row.Name}\"?");
        if (!Ui.Confirm(Window.GetWindow(this), question, Loc.T("تأكيد", "Confirm"), confirmText: Loc.T("متابعة", "Continue"))) return;
        try
        {
            var body = new Dictionary<string, object?>
            {
                ["name"] = row.Name, ["phone"] = row.Phone, ["email"] = row.Email, ["tax_no"] = row.TaxNo,
                ["address"] = row.Address, ["note"] = row.Note, ["active"] = !archive,
            };
            if (_customers) body["credit_limit"] = row.CreditLimit;
            await _session.Api.PutAsync<JsonElement>($"/api/{Kind}/{row.Id}", body);
            await LoadAsync();
            await _session.ReloadAsync(false);
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }
}
