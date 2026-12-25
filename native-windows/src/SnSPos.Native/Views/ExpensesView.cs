using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public sealed class ExpensesView : UserControl
{
    private readonly AppSession _session;
    private readonly DatePicker _from = new() { Width = 130 };
    private readonly DatePicker _to = new() { Width = 130 };
    private readonly DataGrid _grid = new();
    private readonly TextBlock _status = Ui.Status();
    private readonly TextBlock _totalText = new() { FontSize = 19, FontWeight = FontWeights.SemiBold, FlowDirection = FlowDirection.LeftToRight };
    private List<Expense> _rows = new();
    private Window? Owner => Window.GetWindow(this);

    public ExpensesView(AppSession session)
    {
        _session = session;
        FlowDirection = Loc.Direction;
        _from.SelectedDate = DateTime.Today;
        _to.SelectedDate = DateTime.Today;

        var refresh = Ui.Button(Loc.T("تحديث", "Refresh"), "LineButton", (_, _) => _ = LoadAsync(), 8);
        var add = Ui.Button(Loc.T("مصروف جديد", "New expense"), "PrimaryButton", (_, _) => ExpenseForm(), 8);
        var del = Ui.Button(Loc.T("حذف", "Delete"), "LineButton", async (_, _) => await DeleteAsync(), 8);
        refresh.Margin = new Thickness(0, 0, 8, 4);
        add.Margin = new Thickness(0, 0, 8, 4);
        del.Margin = new Thickness(0, 0, 8, 4);
        var bar = new WrapPanel();
        bar.Children.Add(new TextBlock { Text = Loc.T("من", "From"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 6, 4), Foreground = Ui.Res("Muted") });
        _from.Margin = new Thickness(0, 0, 8, 4);
        bar.Children.Add(_from);
        bar.Children.Add(new TextBlock { Text = Loc.T("إلى", "To"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 6, 4), Foreground = Ui.Res("Muted") });
        _to.Margin = new Thickness(0, 0, 8, 4);
        bar.Children.Add(_to);
        bar.Children.Add(refresh);
        bar.Children.Add(add);
        bar.Children.Add(del);

        Ui.Col(_grid, Loc.T("الاسم", "Name"), nameof(Expense.Name), 1.4);
        Ui.Col(_grid, Loc.T("التصنيف", "Category"), nameof(Expense.Category), 0.9);
        Ui.Col(_grid, Loc.T("التاريخ", "Date"), nameof(Expense.WhenText), 1.1);
        Ui.Col(_grid, Loc.T("طريقة الدفع", "Payment"), nameof(Expense.PaymentText), 0.8);
        Ui.Col(_grid, Loc.T("المبلغ", "Amount"), nameof(Expense.AmountText), 0.8);

        var totalRow = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(2, 0, 0, 12) };
        totalRow.Children.Add(new TextBlock { Text = Loc.T("إجمالي المصروفات: ", "Total expenses: "), Foreground = Ui.Res("Muted"), VerticalAlignment = VerticalAlignment.Center });
        totalRow.Children.Add(_totalText);

        var root = new DockPanel();
        var header = Ui.PageHeader(Loc.T("المصروفات", "Expenses"), Loc.T("مصروفات المتجر حسب الفترة وطريقة الدفع.", "Store expenses by period and payment method."));
        DockPanel.SetDock(header, Dock.Top);
        root.Children.Add(header);
        var top = new Border { Style = (Style)Application.Current.Resources["Card"], Padding = new Thickness(12), Margin = new Thickness(0, 0, 0, 12), Child = bar };
        DockPanel.SetDock(top, Dock.Top);
        root.Children.Add(top);
        DockPanel.SetDock(_status, Dock.Bottom);
        root.Children.Add(_status);
        var body = new DockPanel();
        DockPanel.SetDock(totalRow, Dock.Top);
        body.Children.Add(totalRow);
        body.Children.Add(Ui.TableCard(_grid));
        root.Children.Add(body);
        Content = root;
        Loaded += async (_, _) => await LoadAsync();
    }

    private long FromMs() => new DateTimeOffset(DateTime.SpecifyKind((_from.SelectedDate ?? DateTime.Today).Date, DateTimeKind.Local)).ToUnixTimeMilliseconds();
    private long ToMs() => new DateTimeOffset(DateTime.SpecifyKind((_to.SelectedDate ?? DateTime.Today).Date.AddDays(1).AddMilliseconds(-1), DateTimeKind.Local)).ToUnixTimeMilliseconds();

    private async Task LoadAsync()
    {
        _status.Text = Loc.T("جارٍ التحميل...", "Loading...");
        try
        {
            var data = await _session.Api.GetAsync<ExpensesResponse>($"/api/expenses?from={FromMs()}&to={ToMs()}&branch={_session.BranchId}");
            _rows = data.Expenses;
            _grid.ItemsSource = _rows;
            _totalText.Text = _session.FormatMoney(_rows.Sum((e) => e.Amount));
            _status.Text = "";
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }

    private void ExpenseForm()
    {
        var form = new FormWindow(Owner, Loc.T("مصروف جديد", "New expense"), 460);
        var name = form.AddText(Loc.T("الاسم", "Name"));
        var category = form.AddText(Loc.T("التصنيف", "Category"));
        var amount = form.AddText(Loc.T("المبلغ", "Amount"), "", true);
        var method = form.AddCombo(Loc.T("طريقة الدفع", "Payment method"), new[]
        {
            ("cash", Loc.T("نقداً", "Cash")), ("card", Loc.T("بطاقة", "Card")), ("transfer", Loc.T("تحويل", "Transfer")),
        }, "cash");
        var note = form.AddText(Loc.T("ملاحظات", "Notes"));
        form.AddOkCancel(Loc.T("حفظ", "Save"), async () =>
        {
            if (name.Text.Trim().Length == 0) throw new Exception(Loc.T("اكتب اسم المصروف.", "Enter the expense name."));
            if (!Ui.TryMoney(amount.Text, out var value) || value <= 0) throw new Exception(Loc.T("اكتب مبلغاً صحيحاً.", "Enter a valid amount."));
            await _session.Api.PostAsync<JsonElement>("/api/expenses", new
            {
                name = name.Text.Trim(),
                category = category.Text.Trim(),
                amount = value,
                payment = FormWindow.ComboValue(method),
                note = note.Text.Trim(),
                branch_id = _session.BranchId,
            });
            form.DialogResult = true;
        });
        if (form.ShowDialog() == true) _ = LoadAsync();
    }

    private async Task DeleteAsync()
    {
        if (_grid.SelectedItem is not Expense e) { _status.Text = Loc.T("اختر مصروفاً أولاً.", "Select an expense first."); return; }
        if (!Ui.Confirm(Window.GetWindow(this), Loc.T($"حذف المصروف \"{e.Name}\" بقيمة {Loc.Money(e.Amount)}؟", $"Delete expense \"{e.Name}\" for {Loc.Money(e.Amount)}?"),
                Loc.T("حذف مصروف", "Delete expense"), danger: true, confirmText: Loc.T("حذف", "Delete"))) return;
        try
        {
            await _session.Api.DeleteAsync($"/api/expenses/{e.Id}");
            await LoadAsync();
        }
        catch (Exception ex) { _status.Text = ex.Message; }
    }
}
