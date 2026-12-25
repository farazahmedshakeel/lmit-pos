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
        PreviewButton.Content = Loc.T("معاينة الإيصال", "Preview receipt");
        PrintButton.Content = Loc.T("إعادة طباعة الإيصال", "Reprint receipt");
        CloseButton.Content = Loc.T("إغلاق", "Close");
    }

    private void Preview_Click(object sender, RoutedEventArgs e)
    {
        new ReceiptPreviewWindow(_detail, _session.Settings, printAction: (dup) => ReceiptPrinting.PrintSaleAsync(this, _session, _detail, dup)) { Owner = this }.ShowDialog();
    }

    private async void Print_Click(object sender, RoutedEventArgs e)
    {
        PrintButton.IsEnabled = false;
        try
        {
            // A copy printed again later is marked as a copy and uses the same
            // printer route (network agent/ePOS/Star or Windows) as a new sale.
            var err = await ReceiptPrinting.PrintWithPreviewAsync(this, _session, _detail, duplicate: true);
            if (!string.IsNullOrWhiteSpace(err))
                Ui.Alert(this, err, Loc.T("تعذرت الطباعة", "Print did not start"), error: true);
        }
        finally
        {
            PrintButton.IsEnabled = true;
        }
    }

    private void Close_Click(object sender, RoutedEventArgs e) => Close();
}
