using System.Data;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class ReportsView : UserControl
{
    private static readonly (string Key, string Ar, string En)[] Kinds =
    {
        ("sales_daily", "المبيعات اليومية", "Daily sales"),
        ("products", "المبيعات حسب الصنف", "Sales by product"),
        ("categories", "المبيعات حسب التصنيف", "Sales by category"),
        ("employees", "أداء الموظفين", "Employee performance"),
        ("branches", "أداء الفروع", "Branch performance"),
        ("payments", "طرق الدفع", "Payment methods"),
        ("profit", "الأرباح", "Profit"),
        ("expenses", "المصروفات", "Expenses"),
        ("vat", "ضريبة القيمة المضافة", "VAT"),
        ("inventory", "قيمة المخزون", "Inventory valuation"),
        ("stock", "حركة المخزون", "Stock movements"),
        ("customers", "العملاء", "Customers"),
        ("suppliers", "الموردون", "Suppliers"),
        ("returns", "المرتجعات", "Returns"),
        ("cash", "جلسات الصندوق", "Cash sessions"),
        ("closing", "الإغلاق اليومي", "Daily closing"),
    };

    private static readonly Dictionary<string, (string Ar, string En)> ColLabels = new()
    {
        ["day"] = ("اليوم", "Day"), ["count"] = ("العدد", "Count"), ["name"] = ("الاسم", "Name"), ["qty"] = ("الكمية", "Qty"),
        ["method"] = ("الطريقة", "Method"), ["category"] = ("التصنيف", "Category"), ["stock"] = ("المخزون", "Stock"),
        ["barcode"] = ("الباركود", "Barcode"), ["phone"] = ("الهاتف", "Phone"), ["number"] = ("الرقم", "Number"),
        ["reason"] = ("السبب", "Reason"), ["register"] = ("الصندوق", "Register"), ["status"] = ("الحالة", "Status"),
        ["employee"] = ("الموظف", "Employee"), ["kind"] = ("النوع", "Kind"), ["ref"] = ("المرجع", "Ref"),
        ["note"] = ("ملاحظة", "Note"), ["balance"] = ("الرصيد", "Balance"), ["product"] = ("المنتج", "Product"),
        ["low_stock"] = ("حد التنبيه", "Low stock"), ["expiry"] = ("الانتهاء", "Expiry"), ["cost"] = ("التكلفة", "Cost"),
        ["price"] = ("السعر", "Price"), ["cost_value"] = ("قيمة التكلفة", "Cost value"), ["retail_value"] = ("قيمة البيع", "Retail value"),
        ["refund_method"] = ("طريقة الاسترداد", "Refund method"), ["sales_count"] = ("الفواتير", "Sales"),
        ["iso"] = ("التاريخ", "Date"), ["date"] = ("التاريخ", "Date"), ["ts"] = ("الوقت", "Time"), ["sale"] = ("الفاتورة", "Sale"),
        ["supplier"] = ("المورد", "Supplier"), ["branch"] = ("الفرع", "Branch"), ["username"] = ("المستخدم", "Username"),
        ["role"] = ("الدور", "Role"), ["email"] = ("البريد", "Email"), ["address"] = ("العنوان", "Address"),
        ["website"] = ("الموقع", "Website"), ["amount"] = ("المبلغ", "Amount"), ["opening"] = ("الافتتاحي", "Opening"),
        ["counted"] = ("المعدود", "Counted"), ["difference"] = ("الفرق", "Difference"), ["expected"] = ("المتوقع", "Expected"),
        ["sales"] = ("المبيعات", "Sales"), ["refunds"] = ("المرتجعات", "Refunds"), ["gross"] = ("الإجمالي", "Gross"),
        ["discount"] = ("الخصم", "Discount"), ["vat"] = ("الضريبة", "VAT"), ["net"] = ("الصافي", "Net"),
        ["paid"] = ("المدفوع", "Paid"), ["value"] = ("القيمة", "Value"), ["profit"] = ("الربح", "Profit"),
        ["total"] = ("الإجمالي", "Total"), ["purchases"] = ("المشتريات", "Purchases"), ["items"] = ("الأصناف", "Items"),
    };

    private static readonly HashSet<string> MoneyCols = new()
    {
        "total", "net", "vat", "discount", "profit", "cost", "cost_value", "retail_value", "amount", "opening",
        "counted", "expected", "difference", "sales_total", "balance", "price", "line_net", "gross", "sales", "refunds", "paid", "value",
    };

    private static readonly HashSet<string> SumCols = new()
    {
        "count", "qty", "sales", "refunds", "total", "net", "vat", "discount", "profit", "cost", "cost_value",
        "retail_value", "amount", "opening", "counted", "expected", "difference", "sales_total", "sales_count", "balance", "stock", "gross",
    };

    private static readonly HashSet<string> DateCols = new() { "ts", "opened_at", "closed_at", "created_at" };

    private readonly AppSession _session;
    private List<string> _colKeys = new();
    private List<string> _headers = new();
    private List<string[]> _rows = new();
    private string[]? _totalsRow;

    public ReportsView(AppSession session)
    {
        InitializeComponent();
        _session = session;
        FlowDirection = Loc.Direction;
        FromPicker.SelectedDate = DateTime.Today;
        ToPicker.SelectedDate = DateTime.Today;
        KindLabel.Text = Loc.T("نوع التقرير", "Report");
        FromLabel.Text = Loc.T("من", "From");
        ToLabel.Text = Loc.T("إلى", "To");
        RefreshButton.Content = Loc.T("عرض التقرير", "Run report");
        PrintButton.Content = Loc.T("طباعة التقرير", "Print report");
        ExportButton.Content = Loc.T("تصدير CSV", "Export CSV");
        foreach (var (key, ar, en) in Kinds)
            KindBox.Items.Add(new ComboBoxItem { Content = Loc.T(ar, en), Tag = key });
        KindBox.SelectedIndex = 0;
        Loaded += async (_, _) => await LoadAsync();
    }

    private static string Label(string key)
        => ColLabels.TryGetValue(key, out var pair) ? Loc.T(pair.Ar, pair.En) : key.Replace('_', ' ');

    private string CurrentKind() => (KindBox.SelectedItem as ComboBoxItem)?.Tag as string ?? "sales_daily";
    private string KindTitle() => (KindBox.SelectedItem as ComboBoxItem)?.Content as string ?? CurrentKind();

    private static long StartOfDay(DateTime d) => new DateTimeOffset(DateTime.SpecifyKind(d.Date, DateTimeKind.Local)).ToUnixTimeMilliseconds();
    private static long EndOfDay(DateTime d) => new DateTimeOffset(DateTime.SpecifyKind(d.Date.AddDays(1).AddMilliseconds(-1), DateTimeKind.Local)).ToUnixTimeMilliseconds();

    private void Refresh_Click(object sender, RoutedEventArgs e) => _ = LoadAsync();
    private void KindBox_SelectionChanged(object sender, SelectionChangedEventArgs e) { if (IsLoaded) _ = LoadAsync(); }

    private async Task LoadAsync()
    {
        StatusText.Text = Loc.T("جارٍ التحميل...", "Loading...");
        RefreshButton.IsEnabled = false;
        try
        {
            var from = (FromPicker.SelectedDate ?? DateTime.Today).Date;
            var to = (ToPicker.SelectedDate ?? DateTime.Today).Date;
            var kind = CurrentKind();
            var data = await _session.Api.GetAsync<JsonElement>($"/api/reports?kind={kind}&from={StartOfDay(from)}&to={EndOfDay(to)}&branch={_session.BranchId}");
            _colKeys = new List<string>();
            _rows = new List<string[]>();
            _totalsRow = null;
            var rawRows = new List<JsonElement>();
            if (data.TryGetProperty("rows", out var rows) && rows.ValueKind == JsonValueKind.Array)
            {
                foreach (var row in rows.EnumerateArray())
                {
                    if (row.ValueKind != JsonValueKind.Object) continue;
                    if (_colKeys.Count == 0) _colKeys = row.EnumerateObject().Select((p) => p.Name).ToList();
                    rawRows.Add(row);
                }
            }
            _headers = _colKeys.Select(Label).ToList();
            foreach (var row in rawRows)
            {
                var cells = new string[_colKeys.Count];
                for (var i = 0; i < _colKeys.Count; i++)
                {
                    cells[i] = row.TryGetProperty(_colKeys[i], out var v) ? FormatCell(_colKeys[i], v) : "";
                }
                _rows.Add(cells);
            }
            BuildTotals(kind, rawRows);

            var table = new DataTable();
            for (var i = 0; i < _headers.Count; i++)
            {
                var name = _headers[i];
                var unique = name;
                var n = 2;
                while (table.Columns.Contains(unique)) unique = $"{name} {n++}";
                table.Columns.Add(unique, typeof(string));
            }
            foreach (var r in _rows) table.Rows.Add(r.Cast<object>().ToArray());
            if (_totalsRow is not null) table.Rows.Add(_totalsRow.Cast<object>().ToArray());
            Grid.ItemsSource = table.DefaultView;

            var total = data.TryGetProperty("total", out var t) && t.ValueKind == JsonValueKind.Number ? t.GetInt64() : 0;
            SummaryText.Text = $"{KindTitle()} · {from:yyyy-MM-dd} → {to:yyyy-MM-dd} · {Loc.T("عدد الصفوف", "Rows")}: {_rows.Count} · {Loc.T("الإجمالي", "Total")}: {_session.FormatMoney(total)}";
            StatusText.Text = "";
        }
        catch (Exception ex) { StatusText.Text = ex.Message; }
        finally { RefreshButton.IsEnabled = true; }
    }

    private static string FormatCell(string key, JsonElement value)
    {
        if (value.ValueKind == JsonValueKind.Null || value.ValueKind == JsonValueKind.Undefined) return "";
        if (DateCols.Contains(key) && value.ValueKind == JsonValueKind.Number) return Loc.When(value.GetInt64());
        if (MoneyCols.Contains(key) && value.ValueKind == JsonValueKind.Number) return Loc.Money(value.GetInt64());
        if (key is "payment" or "refund_method" && value.ValueKind == JsonValueKind.String) return Ui.PayLabel(value.GetString() ?? "");
        return value.ValueKind == JsonValueKind.String ? value.GetString() ?? "" : value.ToString();
    }

    private void BuildTotals(string kind, List<JsonElement> rawRows)
    {
        if (rawRows.Count == 0 || _colKeys.Count == 0) return;
        var skip = kind == "inventory" ? new HashSet<string> { "cost", "price", "low_stock" }
            : kind == "stock" ? new HashSet<string> { "balance", "stock" } : new HashSet<string>();
        var sums = new Dictionary<string, double>();
        foreach (var key in _colKeys)
        {
            if (!SumCols.Contains(key) || skip.Contains(key)) continue;
            sums[key] = rawRows.Sum((r) => r.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : 0);
        }
        var row = new string[_colKeys.Count];
        var labeled = false;
        for (var i = 0; i < _colKeys.Count; i++)
        {
            var key = _colKeys[i];
            if (sums.TryGetValue(key, out var sum))
                row[i] = MoneyCols.Contains(key) ? Loc.Money((long)Math.Round(sum)) : Math.Round(sum, 2).ToString("0.##", CultureInfo.InvariantCulture);
            else if (!labeled) { row[i] = Loc.T("الإجمالي", "Total"); labeled = true; }
            else row[i] = "";
        }
        _totalsRow = row;
    }

    private void Export_Click(object sender, RoutedEventArgs e)
    {
        if (_rows.Count == 0) { StatusText.Text = Loc.T("لا توجد بيانات للتصدير.", "There is no data to export."); return; }
        var from = (FromPicker.SelectedDate ?? DateTime.Today).Date;
        var to = (ToPicker.SelectedDate ?? DateTime.Today).Date;
        var dialog = new SaveFileDialog
        {
            Title = Loc.T("تصدير التقرير", "Export report"),
            FileName = $"{CurrentKind()}-{from:yyyyMMdd}-{to:yyyyMMdd}.csv",
            Filter = "CSV file (*.csv)|*.csv",
            InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
        };
        if (dialog.ShowDialog() != true) return;
        var sb = new StringBuilder();
        void Line(IEnumerable<string> cells) => sb.AppendLine(string.Join(",", cells.Select(Csv)));
        Line(_headers);
        foreach (var r in _rows) Line(r);
        if (_totalsRow is not null) Line(_totalsRow);
        try
        {
            File.WriteAllText(dialog.FileName, sb.ToString(), new UTF8Encoding(true));
            StatusText.Text = Loc.T("تم حفظ ملف CSV.", "CSV file saved.");
        }
        catch (Exception ex) { StatusText.Text = ex.Message; }
    }

    private void Print_Click(object sender, RoutedEventArgs e)
    {
        if (_rows.Count == 0) { StatusText.Text = Loc.T("لا توجد بيانات للطباعة.", "There is no data to print."); return; }
        var from = (FromPicker.SelectedDate ?? DateTime.Today).Date;
        var to = (ToPicker.SelectedDate ?? DateTime.Today).Date;
        var rows = new List<string[]>(_rows);
        if (_totalsRow is not null) rows.Add(_totalsRow);
        PrintService.PrintTable(Window.GetWindow(this), KindTitle(), $"{from:yyyy-MM-dd} → {to:yyyy-MM-dd}", _headers, rows, _session.Settings);
    }

    private static string Csv(string value) => "\"" + (value ?? "").Replace("\"", "\"\"") + "\"";
}
