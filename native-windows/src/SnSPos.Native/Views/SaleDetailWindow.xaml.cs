using System.Windows;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class SaleDetailWindow : Window
{
    private readonly SaleDetailResponse _detail;
    private readonly AppSession _session;

    public SaleDetailWindow(SaleDetailResponse detail, AppSession session)
    {
        InitializeComponent();
        _detail = detail; _session = session;
        FlowDirection = Loc.Direction;
        Title = Loc.T("تفاصيل الفاتورة", "Sale details");
        HeadingText.Text = Loc.T("فاتورة ", "Sale ") + detail.Sale.Number;
        var parts = new List<string> { Loc.When(detail.Sale.Ts), detail.Sale.Cashier, Loc.T("الدفع: ", "Payment: ") + detail.Sale.PaymentText };
        if (detail.Customer is not null) parts.Add(Loc.T("العميل: ", "Customer: ") + detail.Customer.Name);
        if (detail.Sale.Status == "voided") parts.Add(Loc.T("ملغاة", "Voided"));
        SubText.Text = string.Join("  |  ", parts);
        TotalText.Text = Loc.T("الإجمالي: ", "Total: ") + _session.FormatMoney(detail.Sale.Total);
        ItemsGrid.ItemsSource = detail.Items;
        PrintButton.Content = Loc.T("طباعة الإيصال", "Print receipt");
        CloseButton.Content = Loc.T("إغلاق", "Close");
    }

    private void Print_Click(object sender, RoutedEventArgs e)
        => PrintService.PrintReceipt(Window.GetWindow(this), _detail, _session.Settings);

    private void Close_Click(object sender, RoutedEventArgs e) => Close();
}
