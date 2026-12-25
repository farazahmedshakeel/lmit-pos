using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public sealed class CashView : UserControl
{
    private sealed class CashDetailDto
    {
        [System.Text.Json.Serialization.JsonPropertyName("session")] public CashSession? Session { get; set; }
    }

    private sealed class HandoverDto
    {
        [System.Text.Json.Serialization.JsonPropertyName("handover")] public CashHandover? Handover { get; set; }
    }

    private readonly AppSession _session;
    private readonly StackPanel _body = new();
    private readonly TextBlock _status = Ui.Status();
    private CashResponse? _cash;
    private DataGrid? _closedGrid;
    private Window? Owner => Window.GetWindow(this);

    public CashView(AppSession session)
    {
        _session = session;
        FlowDirection = Loc.Direction;
        var refresh = Ui.Button(Loc.T("تحديث", "Refresh"), "LineButton", (_, _) => _ = LoadAsync(), 0);
        var top = new Border
        {
            Style = (Style)Application.Current.Resources["Card"], Padding = new Thickness(12), Margin = new Thickness(0, 0, 0, 12),
            Child = refresh, HorizontalAlignment = HorizontalAlignment.Left,
        };
        var root = new DockPanel();
        var header = Ui.PageHeader(Loc.T("الصندوق", "Cash register"), Loc.T("جلسة الصندوق الحالية والحركات النقدية.", "Current register session and cash movements."));
        DockPanel.SetDock(header, Dock.Top);
        root.Children.Add(header);
        DockPanel.SetDock(top, Dock.Top);
        root.Children.Add(top);
        DockPanel.SetDock(_status, Dock.Bottom);
        root.Children.Add(_status);
        root.Children.Add(new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = _body });
        Content = root;
        Loaded += async (_, _) => await LoadAsync();
    }

    private async Task LoadAsync()
    {
        _status.Text = Loc.T("جارٍ التحميل...", "Loading...");
        try
        {
            _cash = await _session.Api.GetAsync<CashResponse>($"/api/cash?branch={_session.BranchId}");
            Render();
            _status.Text = "";
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }

    private static StackPanel Stat(string label, string value)
    {
        var box = new StackPanel { Margin = new Thickness(0, 0, 28, 10), MinWidth = 110 };
        box.Children.Add(new TextBlock { Text = label, Foreground = Ui.Res("Muted"), FontSize = 12 });
        box.Children.Add(new TextBlock { Text = value, FontSize = 18, FontWeight = FontWeights.SemiBold, FlowDirection = FlowDirection.LeftToRight });
        return box;
    }

    private static string KindText(string kind) => kind switch
    {
        "withdraw" => Loc.T("سحب", "Withdraw"),
        "deposit" => Loc.T("إيداع", "Deposit"),
        "expense" => Loc.T("مصروف", "Expense"),
        "refund" => Loc.T("مرتجع", "Refund"),
        "supplier_payment" => Loc.T("دفع مورد", "Supplier payment"),
        "purchase_payment" => Loc.T("دفع مشتريات", "Purchase payment"),
        _ => kind,
    };

    private void Render()
    {
        _body.Children.Clear();
        var c = _cash;
        if (c is null) return;
        var s = c.Session;

        if (s is not null)
        {
            var card = new StackPanel();
            var head = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
            var btns = new WrapPanel { HorizontalAlignment = HorizontalAlignment.Right };
            DockPanel.SetDock(btns, Dock.Right);
            var withdraw = Ui.Button(Loc.T("سحب", "Withdraw"), "LineButton", (_, _) => MoveForm("withdraw"), 6);
            var deposit = Ui.Button(Loc.T("إيداع", "Deposit"), "LineButton", (_, _) => MoveForm("deposit"), 6);
            var handover = Ui.Button(Loc.T("تسليم الصندوق", "Handover"), "LineButton", (_, _) => _ = HandoverAsync(), 6);
            var close = Ui.Button(Loc.T("إغلاق الصندوق", "Close register"), "PrimaryButton", (_, _) => CloseForm(), 0);
            foreach (var b in new[] { withdraw, deposit, handover, close }) { b.Margin = new Thickness(0, 0, 6, 4); btns.Children.Add(b); }
            head.Children.Add(btns);
            head.Children.Add(new TextBlock { Text = Loc.T("الصندوق", "Register") + " · " + s.Register, FontSize = 17, FontWeight = FontWeights.Bold, VerticalAlignment = VerticalAlignment.Center });
            card.Children.Add(head);

            var stats = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
            stats.Children.Add(Stat(Loc.T("الافتتاحي", "Opening"), s.OpeningText));
            stats.Children.Add(Stat(Loc.T("مبيعات النقد", "Cash sales"), s.CashSalesText));
            stats.Children.Add(Stat(Loc.T("مبيعات البطاقة", "Card sales"), s.CardSalesText));
            stats.Children.Add(Stat(Loc.T("المصروفات", "Expenses"), s.ExpensesText));
            stats.Children.Add(Stat(Loc.T("مرتجعات نقدية", "Cash refunds"), s.CashRefundsText));
            stats.Children.Add(Stat(Loc.T("النقد المتوقع", "Expected cash"), s.ExpectedCashText));
            card.Children.Add(stats);

            if (s.Moves.Count > 0)
            {
                var moves = s.Moves.OrderByDescending((m) => m.Ts).ToList();
                var grid = new DataGrid { Height = 150, ItemsSource = moves, Margin = new Thickness(0, 4, 0, 0) };
                Ui.Col(grid, Loc.T("الوقت", "Time"), nameof(CashMove.WhenText), 1.1);
                Ui.Col(grid, Loc.T("النوع", "Kind"), nameof(CashMove.Kind), 0.7);
                Ui.Col(grid, Loc.T("السبب", "Reason"), nameof(CashMove.Reason), 1.6);
                Ui.Col(grid, Loc.T("المبلغ", "Amount"), nameof(CashMove.AmountText), 0.8);
                card.Children.Add(grid);
            }
            _body.Children.Add(Ui.Card(card));
        }
        else
        {
            var card = new StackPanel();
            card.Children.Add(Ui.SectionTitle(Loc.T("حالة الصندوق", "Register status")));
            card.Children.Add(new TextBlock { Text = Loc.T("لا يوجد صندوق مفتوح. افتح الصندوق لبدء تسجيل النقد.", "No open register. Open the register to start recording cash."), Foreground = Ui.Res("Muted"), Margin = new Thickness(0, 0, 0, 10) });
            card.Children.Add(Ui.Button(Loc.T("فتح الصندوق", "Open register"), "PrimaryButton", (_, _) => OpenForm(), 0));
            _body.Children.Add(Ui.Card(card));
        }

        var closed = c.Recent.Where((r) => r.Status == "closed").ToList();
        var closedCard = new StackPanel();
        var closedHead = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
        var printBtn = Ui.Button(Loc.T("طباعة تقرير الإغلاق", "Print closing report"), "LineButton", (_, _) => _ = PrintClosingAsync(), 0);
        DockPanel.SetDock(printBtn, Dock.Right);
        closedHead.Children.Add(printBtn);
        closedHead.Children.Add(Ui.SectionTitle(Loc.T("جلسات الصندوق", "Register sessions")));
        closedCard.Children.Add(closedHead);
        var closedGrid = new DataGrid { Height = 210, ItemsSource = closed, Margin = new Thickness(0, 0, 0, 4) };
        Ui.Col(closedGrid, Loc.T("الصندوق", "Register"), nameof(CashSession.RegisterText), 0.8);
        Ui.Col(closedGrid, Loc.T("الكاشير", "Cashier"), nameof(CashSession.EmployeeText), 1);
        Ui.Col(closedGrid, Loc.T("فُتح", "Opened"), nameof(CashSession.OpenedText), 1.1);
        Ui.Col(closedGrid, Loc.T("أُغلق", "Closed"), nameof(CashSession.ClosedText), 1.1);
        Ui.Col(closedGrid, Loc.T("المتوقع", "Expected"), nameof(CashSession.ExpectedText), 0.8);
        Ui.Col(closedGrid, Loc.T("المعدود", "Counted"), nameof(CashSession.CountedText), 0.8);
        Ui.Col(closedGrid, Loc.T("الفرق", "Difference"), nameof(CashSession.DifferenceText), 0.8);
        closedCard.Children.Add(closedGrid);
        _closedGrid = closedGrid;
        _body.Children.Add(Ui.Card(closedCard));

        var handCard = new StackPanel();
        handCard.Children.Add(Ui.SectionTitle(Loc.T("سجل تسليم الصندوق", "Cashier handovers")));
        var handGrid = new DataGrid { Height = Math.Min(220, 42 + c.Handovers.Count * 34), ItemsSource = c.Handovers, Margin = new Thickness(0, 0, 0, 4) };
        Ui.Col(handGrid, Loc.T("الوقت", "Time"), nameof(CashHandover.WhenText), 1.1);
        Ui.Col(handGrid, Loc.T("من", "From"), nameof(CashHandover.FromEmployee), 0.9);
        Ui.Col(handGrid, Loc.T("إلى", "To"), nameof(CashHandover.ToEmployee), 0.9);
        Ui.Col(handGrid, Loc.T("المتوقع", "Expected"), nameof(CashHandover.ExpectedText), 0.8);
        Ui.Col(handGrid, Loc.T("المعدود", "Counted"), nameof(CashHandover.CountedText), 0.8);
        Ui.Col(handGrid, Loc.T("الفرق", "Difference"), nameof(CashHandover.DifferenceText), 0.8);
        Ui.Col(handGrid, Loc.T("ملاحظة", "Note"), nameof(CashHandover.Note), 1.2);
        handCard.Children.Add(handGrid);
        if (c.Handovers.Count == 0)
            handCard.Children.Add(new TextBlock { Text = Loc.T("لا توجد عمليات تسليم بعد.", "No handovers yet."), Foreground = Ui.Res("Muted") });
        _body.Children.Add(Ui.Card(handCard));
    }

    private void OpenForm()
    {
        var form = new FormWindow(Owner, Loc.T("فتح الصندوق", "Open register"), 400);
        var opening = form.AddText(Loc.T("الرصيد الافتتاحي", "Opening cash"), "0", true);
        form.AddOkCancel(Loc.T("فتح الصندوق", "Open register"), async () =>
        {
            if (!Ui.TryMoney(opening.Text, out var value)) throw new Exception(Loc.T("اكتب مبلغاً صحيحاً.", "Enter a valid amount."));
            await _session.Api.PostAsync<JsonElement>("/api/cash/open", new { opening = value, register = "main", branch_id = _session.BranchId });
            form.DialogResult = true;
        });
        if (form.ShowDialog() == true) _ = LoadAsync();
    }

    private void MoveForm(string kind)
    {
        var form = new FormWindow(Owner, kind == "withdraw" ? Loc.T("سحب نقدي", "Withdraw cash") : Loc.T("إيداع نقدي", "Deposit cash"), 420);
        var amount = form.AddText(Loc.T("المبلغ", "Amount"), "", true);
        var reason = form.AddText(Loc.T("السبب", "Reason"), kind == "withdraw" ? Loc.T("سحب", "Withdraw") : Loc.T("إيداع", "Deposit"));
        form.AddOkCancel(Loc.T("حفظ", "Save"), async () =>
        {
            if (!Ui.TryMoney(amount.Text, out var value) || value <= 0) throw new Exception(Loc.T("اكتب مبلغاً صحيحاً.", "Enter a valid amount."));
            if (reason.Text.Trim().Length == 0) throw new Exception(Loc.T("اكتب السبب.", "Enter the reason."));
            await _session.Api.PostAsync<JsonElement>("/api/cash/move", new { kind, amount = value, reason = reason.Text.Trim(), branch_id = _session.BranchId });
            form.DialogResult = true;
        });
        if (form.ShowDialog() == true) _ = LoadAsync();
    }

    private void CloseForm()
    {
        var s = _cash?.Session;
        if (s is null) return;
        var form = new FormWindow(Owner, Loc.T("إغلاق الصندوق", "Close register"), 430);
        form.AddHint($"{Loc.T("النقد المتوقع", "Expected cash")}: {Loc.Money(s.ExpectedCash)}   |   {Loc.T("مبيعات النقد", "Cash sales")}: {Loc.Money(s.CashSales)}");
        var counted = form.AddText(Loc.T("النقد المعدود", "Counted cash"), Loc.Money(s.ExpectedCash), true);
        var note = form.AddText(Loc.T("ملاحظات", "Notes"));
        form.AddOkCancel(Loc.T("إغلاق الصندوق", "Close register"), async () =>
        {
            if (!Ui.TryMoney(counted.Text, out var value)) throw new Exception(Loc.T("اكتب مبلغاً صحيحاً.", "Enter a valid amount."));
            var res = await _session.Api.PostAsync<CashDetailDto>("/api/cash/close", new { session_id = s.Id, counted = value, note = note.Text.Trim() });
            form.DialogResult = true;
            await LoadAsync();
            if (res.Session is not null) PrintService.PrintClosing(Owner ?? Window.GetWindow(this)!, res.Session, _session.Settings);
        });
        form.ShowDialog();
    }

    private async Task HandoverAsync()
    {
        var s = _cash?.Session;
        if (s is null) return;
        var employees = new List<string>();
        try
        {
            using var doc = JsonDocument.Parse(await _session.Api.GetRawAsync("/api/state"));
            if (doc.RootElement.TryGetProperty("employees", out var arr) && arr.ValueKind == JsonValueKind.Array)
                foreach (var e in arr.EnumerateArray())
                {
                    var name = e.TryGetProperty("name", out var n) ? n.GetString() ?? "" : "";
                    if (name.Length > 0 && name != s.Employee) employees.Add(name);
                }
        }
        catch { /* employee list is optional */ }
        if (employees.Count == 0)
        {
            _status.Text = Loc.T("أضف موظفاً آخر أولاً من صفحة الموظفين.", "Add another employee first on the Employees page.");
            return;
        }
        var form = new FormWindow(Owner, Loc.T("تسليم الصندوق لموظف آخر", "Cashier handover"), 460);
        form.AddHint(Loc.T("ينتقل الصندوق المفتوح إلى الموظف المختار مع توثيق عدّ النقد.", "The open register moves to the chosen employee with a documented cash count."));
        form.AddHint($"{Loc.T("الموظف الحالي", "Current employee")}: {s.Employee}   |   {Loc.T("النقد المتوقع", "Expected cash")}: {Loc.Money(s.ExpectedCash)}");
        var to = form.AddCombo(Loc.T("الموظف المستلم", "Receiving employee"), employees.Select((n) => (n, n)), employees[0]);
        var counted = form.AddText(Loc.T("النقد المعدود", "Counted cash"), Loc.Money(s.ExpectedCash), true);
        var note = form.AddText(Loc.T("ملاحظة", "Note"));
        form.AddOkCancel(Loc.T("تسليم الصندوق", "Hand over register"), async () =>
        {
            if (!Ui.TryMoney(counted.Text, out var value)) throw new Exception(Loc.T("اكتب مبلغاً صحيحاً.", "Enter a valid amount."));
            var res = await _session.Api.PostAsync<HandoverDto>("/api/cash/handover", new
            {
                session_id = s.Id, to_employee = FormWindow.ComboValue(to), counted = value, note = note.Text.Trim(), branch_id = _session.BranchId,
            });
            form.DialogResult = true;
            _status.Text = Loc.T("تم تسليم الصندوق إلى ", "Register handed over to ") + (res.Handover?.ToEmployee ?? "");
            await LoadAsync();
        });
        form.ShowDialog();
    }

    private async Task PrintClosingAsync()
    {
        if (_closedGrid?.SelectedItem is not CashSession row)
        {
            _status.Text = Loc.T("اختر جلسة مغلقة أولاً.", "Select a closed session first.");
            return;
        }
        try
        {
            var detail = await _session.Api.GetAsync<CashDetailDto>($"/api/cash/{row.Id}");
            if (detail.Session is not null) PrintService.PrintClosing(Owner ?? Window.GetWindow(this)!, detail.Session, _session.Settings);
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }
}
