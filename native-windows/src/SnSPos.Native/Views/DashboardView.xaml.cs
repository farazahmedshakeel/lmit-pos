using System.Windows;
using System.Windows.Controls;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class DashboardView : UserControl
{
    private readonly AppSession _session;

    public DashboardView(AppSession session)
    {
        InitializeComponent();
        _session = session;
        FlowDirection = Loc.Direction;
        FromPicker.SelectedDate = DateTime.Today;
        ToPicker.SelectedDate = DateTime.Today;
        FromLabel.Text = Loc.T("من", "From");
        ToLabel.Text = Loc.T("إلى", "To");
        RefreshButton.Content = Loc.T("تحديث", "Refresh");
        LblTotal.Text = Loc.T("إجمالي المبيعات", "Total sales");
        LblCount.Text = Loc.T("عدد الفواتير", "Invoices");
        LblCash.Text = Loc.T("النقد", "Cash");
        LblCard.Text = Loc.T("البطاقات", "Card");
        LblVat.Text = Loc.T("ضريبة القيمة المضافة", "VAT");
        LblProfit.Text = Loc.T("الربح", "Profit");
        LblReturns.Text = Loc.T("المرتجعات", "Returns");
        LblLow.Text = Loc.T("أصناف قليلة المخزون", "Low stock items");
        RecentTitle.Text = Loc.T("أحدث المبيعات", "Recent sales");
        TopTitle.Text = Loc.T("أكثر المنتجات مبيعاً", "Top products");
        LowTitle.Text = Loc.T("تنبيه المخزون", "Low stock");
        Loaded += async (_, _) => await LoadAsync();
    }

    private void Refresh_Click(object sender, RoutedEventArgs e) => _ = LoadAsync();

    private async Task LoadAsync()
    {
        StatusText.Text = Loc.T("جارٍ التحميل...", "Loading...");
        RefreshButton.IsEnabled = false;
        try
        {
            var fromDate = (FromPicker.SelectedDate ?? DateTime.Today).Date;
            var toDate = (ToPicker.SelectedDate ?? DateTime.Today).Date.AddDays(1).AddMilliseconds(-1);
            var from = new DateTimeOffset(DateTime.SpecifyKind(fromDate, DateTimeKind.Local)).ToUnixTimeMilliseconds();
            var to = new DateTimeOffset(DateTime.SpecifyKind(toDate, DateTimeKind.Local)).ToUnixTimeMilliseconds();
            var data = await _session.Api.GetAsync<DashboardResponse>($"/api/dashboard?from={from}&to={to}&branch={_session.BranchId}");
            var t = data.Totals;
            ValTotal.Text = _session.FormatMoney(t.Total);
            ValCount.Text = t.Count.ToString();
            ValCash.Text = _session.FormatMoney(t.Cash);
            ValCard.Text = _session.FormatMoney(t.Card);
            ValVat.Text = _session.FormatMoney(t.Vat);
            ValProfit.Text = _session.FormatMoney(t.Profit);
            ValReturns.Text = _session.FormatMoney(t.Returns);
            ValLow.Text = data.LowStock.Count.ToString();
            RecentGrid.ItemsSource = data.Recent;
            TopGrid.ItemsSource = data.Top;
            LowGrid.ItemsSource = data.LowStock;
            StatusText.Text = "";
        }
        catch (Exception ex)
        {
            StatusText.Text = ex.Message;
        }
        finally { RefreshButton.IsEnabled = true; }
    }
}
