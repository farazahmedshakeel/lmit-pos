using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public sealed class EmployeesView : UserControl
{
    private sealed class EmpRow
    {
        public int Id { get; set; }
        public string Name { get; set; } = "";
        public string Role { get; set; } = "";
        public string RoleText => Ui.RoleLabel(Role);
        public string BranchName { get; set; } = "";
        public int BranchId { get; set; }
        public int Active { get; set; } = 1;
        public string Permissions { get; set; } = "[]";
        public string ActiveText => Active != 0 ? Loc.T("نشط", "Active") : Loc.T("مؤرشف", "Archived");
    }

    private sealed class BranchDto
    {
        [System.Text.Json.Serialization.JsonPropertyName("branches")] public List<Branch> Branches { get; set; } = new();
    }

    private readonly AppSession _session;
    private readonly DataGrid _grid = new();
    private readonly TextBlock _status = Ui.Status();
    private List<EmpRow> _rows = new();
    private List<Branch> _branches = new();
    private string[] _roles = { "owner", "manager", "cashier" };
    private string[] _permissions = Array.Empty<string>();
    private Window? Owner => Window.GetWindow(this);

    public EmployeesView(AppSession session)
    {
        _session = session;
        FlowDirection = Loc.Direction;

        var add = Ui.Button(Loc.T("موظف جديد", "New employee"), "PrimaryButton", (_, _) => EmployeeForm(null), 8);
        var edit = Ui.Button(Loc.T("تعديل", "Edit"), "LineButton", (_, _) => { if (_grid.SelectedItem is EmpRow r) EmployeeForm(r); }, 8);
        var refresh = Ui.Button(Loc.T("تحديث", "Refresh"), "LineButton", (_, _) => _ = LoadAsync(), 8);
        var bar = new WrapPanel();
        foreach (var b in new[] { add, edit, refresh })
        {
            b.Margin = new Thickness(0, 0, 8, 4);
            bar.Children.Add(b);
        }

        Ui.Col(_grid, Loc.T("الاسم", "Name"), nameof(EmpRow.Name), 1.4);
        Ui.Col(_grid, Loc.T("الدور", "Role"), nameof(EmpRow.RoleText), 1);
        Ui.Col(_grid, Loc.T("الفرع", "Branch"), nameof(EmpRow.BranchName), 1);
        Ui.Col(_grid, Loc.T("الحالة", "Status"), nameof(EmpRow.ActiveText), 0.7);
        _grid.MouseDoubleClick += (_, _) => { if (_grid.SelectedItem is EmpRow r) EmployeeForm(r); };

        var root = new DockPanel();
        var header = Ui.PageHeader(Loc.T("الموظفون", "Employees"), Loc.T("الموظفون والأدوار والصلاحيات.", "Staff, roles and permissions."));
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

    private async Task LoadAsync()
    {
        _status.Text = Loc.T("جارٍ التحميل...", "Loading...");
        try
        {
            using (var perms = JsonDocument.Parse(await _session.Api.GetRawAsync("/api/permissions")))
            {
                if (perms.RootElement.TryGetProperty("permissions", out var p) && p.ValueKind == JsonValueKind.Array)
                    _permissions = p.EnumerateArray().Select((x) => x.GetString() ?? "").Where((x) => x.Length > 0).ToArray();
                if (perms.RootElement.TryGetProperty("roles", out var r) && r.ValueKind == JsonValueKind.Object)
                    _roles = r.EnumerateObject().Select((x) => x.Name).ToArray();
            }
            _branches = (await _session.Api.GetAsync<BranchDto>("/api/branches")).Branches;
            using (var doc = JsonDocument.Parse(await _session.Api.GetRawAsync("/api/employees")))
            {
                var names = _branches.ToDictionary((b) => b.Id, (b) => b.Name);
                _rows = new List<EmpRow>();
                foreach (var e in doc.RootElement.GetProperty("employees").EnumerateArray())
                {
                    var branchId = e.TryGetProperty("branch_id", out var bid) && bid.ValueKind == JsonValueKind.Number ? bid.GetInt32() : (_session.BranchId);
                    _rows.Add(new EmpRow
                    {
                        Id = e.GetProperty("id").GetInt32(),
                        Name = e.TryGetProperty("name", out var n) ? n.GetString() ?? "" : "",
                        Role = e.TryGetProperty("role", out var ro) ? ro.GetString() ?? "" : "",
                        BranchId = branchId,
                        BranchName = names.TryGetValue(branchId, out var bn) ? bn : "",
                        Active = e.TryGetProperty("active", out var a) && a.ValueKind == JsonValueKind.Number ? a.GetInt32() : 1,
                        Permissions = e.TryGetProperty("permissions", out var pm) ? (pm.ValueKind == JsonValueKind.String ? pm.GetString() ?? "[]" : pm.GetRawText()) : "[]",
                    });
                }
            }
            _grid.ItemsSource = _rows;
            _status.Text = "";
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }

    private void EmployeeForm(EmpRow? row)
    {
        var form = new FormWindow(Owner, row is null ? Loc.T("موظف جديد", "New employee") : Loc.T("تعديل الموظف", "Edit employee"), 560);
        var name = form.AddText(Loc.T("الاسم", "Name"), row?.Name ?? "");
        var pin = form.AddText(row is null ? Loc.T("الرقم السري (4-8 أرقام)", "PIN (4-8 digits)") : Loc.T("الرقم السري الجديد (اتركه فارغاً للإبقاء على الحالي)", "New PIN (leave empty to keep the current one)"), "", true);
        var role = form.AddCombo(Loc.T("الدور", "Role"), _roles.Select((r) => (r, Ui.RoleLabel(r))), row?.Role ?? "cashier");
        var branchOptions = _branches.Select((b) => (b.Id.ToString(), b.Name)).ToList();
        if (branchOptions.Count == 0) branchOptions.Add((_session.BranchId.ToString(), _session.BranchName));
        var branch = form.AddCombo(Loc.T("الفرع", "Branch"), branchOptions, (row?.BranchId ?? _session.BranchId).ToString());

        var current = new HashSet<string>();
        if (row is not null)
        {
            try
            {
                using var doc = JsonDocument.Parse(row.Permissions);
                if (doc.RootElement.ValueKind == JsonValueKind.Array)
                    foreach (var item in doc.RootElement.EnumerateArray()) if (item.GetString() is string s) current.Add(s);
            }
            catch { /* no custom permissions */ }
        }
        form.Add(Ui.Label(Loc.T("الصلاحيات", "Permissions")));
        var wrap = new WrapPanel();
        var checks = new List<CheckBox>();
        foreach (var perm in _permissions)
        {
            var cb = new CheckBox { Content = Ui.PermLabel(perm), Tag = perm, IsChecked = current.Contains(perm), Width = 230, Margin = new Thickness(0, 0, 8, 7) };
            checks.Add(cb);
            wrap.Children.Add(cb);
        }
        form.Add(new ScrollViewer { Height = 170, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, Content = wrap, Margin = new Thickness(0, 0, 0, 10) });
        var active = form.AddCheck(Loc.T("نشط", "Active"), row is null || row.Active != 0);
        form.AddOkCancel(Loc.T("حفظ", "Save"), async () =>
        {
            if (name.Text.Trim().Length == 0) throw new Exception(Loc.T("اكتب اسم الموظف.", "Enter the employee name."));
            var pinText = pin.Text.Trim();
            if (pinText.Length > 0 && (pinText.Length < 4 || pinText.Length > 8 || !pinText.All(char.IsDigit)))
                throw new Exception(Loc.T("الرقم السري يجب أن يكون من 4 إلى 8 أرقام.", "The PIN must be 4 to 8 digits."));
            var perms = checks.Where((c) => c.IsChecked == true).Select((c) => (string)c.Tag).ToList();
            var body = new Dictionary<string, object?>
            {
                ["name"] = name.Text.Trim(),
                ["role"] = FormWindow.ComboValue(role),
                ["branch_id"] = int.TryParse(FormWindow.ComboValue(branch), out var bid) ? bid : _session.BranchId,
                ["permissions"] = perms,
                ["active"] = active.IsChecked == true,
            };
            if (pinText.Length > 0) body["pin"] = pinText;
            if (row is null) await _session.Api.PostAsync<JsonElement>("/api/employees", body);
            else await _session.Api.PutAsync<JsonElement>($"/api/employees/{row.Id}", body);
            form.DialogResult = true;
        });
        if (form.ShowDialog() == true) _ = LoadAsync();
    }
}
