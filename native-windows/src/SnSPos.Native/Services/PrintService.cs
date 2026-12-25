using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using QRCoder;

namespace SnSPos.Native.Services;

public static class PrintService
{
    private static FontFamily Font => new("Segoe UI, Noto Naskh Arabic, Arial");

    private static string PayLabel(string method) => method switch
    {
        "cash" => Loc.T("نقداً", "Cash"),
        "card" => Loc.T("بطاقة", "Card"),
        "mada" => "mada",
        "transfer" => Loc.T("تحويل", "Transfer"),
        "credit" => Loc.T("آجل", "Credit"),
        "split" => Loc.T("دفع مقسم", "Split"),
        _ => string.IsNullOrWhiteSpace(method) ? Loc.T("أخرى", "Other") : method,
    };

    private static BitmapImage? QrImage(string base64)
    {
        if (string.IsNullOrWhiteSpace(base64)) return null;
        try
        {
            var bytes = Convert.FromBase64String(base64);
            using var gen = new QRCodeGenerator();
            using var data = gen.CreateQrCode(bytes, QRCodeGenerator.ECCLevel.M);
            var png = new PngByteQRCode(data).GetGraphic(8);
            var image = new BitmapImage();
            using var ms = new MemoryStream(png);
            image.BeginInit();
            image.CacheOption = BitmapCacheOption.OnLoad;
            image.StreamSource = ms;
            image.EndInit();
            image.Freeze();
            return image;
        }
        catch { return null; }
    }

    private static Paragraph Line(string text, double size = 11, bool bold = false, TextAlignment align = TextAlignment.Left, bool rtl = false)
        => new(new Run(text) { FontSize = size, FontWeight = bold ? FontWeights.Bold : FontWeights.Normal })
        {
            TextAlignment = align,
            FlowDirection = rtl ? FlowDirection.RightToLeft : FlowDirection.LeftToRight,
            Margin = new Thickness(0, 1, 0, 1),
        };

    private static Table ItemTable(IEnumerable<(string Name, string Qty, string Total)> rows)
    {
        var table = new Table { CellSpacing = 0, Margin = new Thickness(0, 4, 0, 4) };
        table.Columns.Add(new TableColumn { Width = new GridLength(1.7, GridUnitType.Star) });
        table.Columns.Add(new TableColumn { Width = new GridLength(0.55, GridUnitType.Star) });
        table.Columns.Add(new TableColumn { Width = new GridLength(0.9, GridUnitType.Star) });
        var group = new TableRowGroup();
        foreach (var row in rows)
        {
            var tr = new TableRow();
            tr.Cells.Add(Cell(row.Name, TextAlignment.Left));
            tr.Cells.Add(Cell(row.Qty, TextAlignment.Center));
            tr.Cells.Add(Cell(row.Total, TextAlignment.Right));
            group.Rows.Add(tr);
        }
        table.RowGroups.Add(group);
        return table;
        static TableCell Cell(string text, TextAlignment align) => new(new Paragraph(new Run(text))
        {
            TextAlignment = align,
            Margin = new Thickness(1, 1, 1, 1),
        });
    }

    private static Table SummaryTable(IEnumerable<(string Label, string Value, bool Bold)> rows)
    {
        var table = new Table { CellSpacing = 0, Margin = new Thickness(0, 4, 0, 4) };
        table.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
        table.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
        var group = new TableRowGroup();
        foreach (var row in rows)
        {
            var tr = new TableRow();
            tr.Cells.Add(new TableCell(new Paragraph(new Run(row.Label) { FontWeight = row.Bold ? FontWeights.Bold : FontWeights.Normal, FontSize = row.Bold ? 12 : 11 }) { Margin = new Thickness(1, 1, 1, 1) }));
            tr.Cells.Add(new TableCell(new Paragraph(new Run(row.Value) { FontWeight = row.Bold ? FontWeights.Bold : FontWeights.Normal, FontSize = row.Bold ? 12 : 11 }) { TextAlignment = TextAlignment.Right, Margin = new Thickness(1, 1, 1, 1) }));
            group.Rows.Add(tr);
        }
        table.RowGroups.Add(group);
        return table;
    }

    public static FlowDocument BuildReceipt(SaleDetailResponse detail, SettingsData settings, double pageWidth)
    {
        var sale = detail.Sale;
        var rtl = Loc.IsArabic;
        var doc = new FlowDocument
        {
            FontFamily = Font,
            FontSize = 10.5,
            PagePadding = new Thickness(6),
            PageWidth = Math.Max(180, pageWidth),
            ColumnWidth = Math.Max(180, pageWidth),
            FlowDirection = rtl ? FlowDirection.RightToLeft : FlowDirection.LeftToRight,
        };
        var seller = settings.Seller;
        var store = settings.Store;
        var receipt = settings.Receipt;
        var header = rtl ? (string.IsNullOrWhiteSpace(receipt.HeaderAr) ? seller.Name : receipt.HeaderAr) : (string.IsNullOrWhiteSpace(receipt.HeaderEn) ? seller.Name : receipt.HeaderEn);
        doc.Blocks.Add(Line(string.IsNullOrWhiteSpace(header) ? seller.Name : header, 15, true, TextAlignment.Center, rtl));
        if (!string.IsNullOrWhiteSpace(seller.Address)) doc.Blocks.Add(Line(seller.Address, 9, false, TextAlignment.Center, rtl));
        if (!string.IsNullOrWhiteSpace(seller.Vat)) doc.Blocks.Add(Line(Loc.T("الرقم الضريبي: ", "VAT No: ") + seller.Vat, 9, false, TextAlignment.Center, rtl));
        if (!string.IsNullOrWhiteSpace(store.Phone)) doc.Blocks.Add(Line(Loc.T("هاتف: ", "Phone: ") + store.Phone, 9, false, TextAlignment.Center, rtl));
        doc.Blocks.Add(Line("--------------------------------", 9, false, TextAlignment.Center, rtl));
        doc.Blocks.Add(Line(Loc.T("فاتورة ضريبية مبسطة", "Simplified Tax Invoice"), 11, true, TextAlignment.Center, rtl));
        doc.Blocks.Add(Line(Loc.T("رقم الفاتورة: ", "Invoice No: ") + sale.Number, 9.5, false, TextAlignment.Center, rtl));
        doc.Blocks.Add(Line(Loc.When(sale.Ts) + "  |  " + sale.Cashier, 9, false, TextAlignment.Center, rtl));
        if (detail.Customer is not null)
            doc.Blocks.Add(Line(Loc.T("العميل: ", "Customer: ") + detail.Customer.Name, 9, false, TextAlignment.Center, rtl));
        doc.Blocks.Add(ItemTable(detail.Items.Select((i) => (i.DisplayName, "x" + i.QtyText, Loc.Money(i.LineTotal)))));
        var rows = new List<(string, string, bool)>
        {
            (Loc.T("الإجمالي قبل الخصم", "Subtotal"), Loc.Money(sale.Gross), false),
        };
        if (sale.Discount > 0) rows.Add((Loc.T("الخصم", "Discount"), "-" + Loc.Money(sale.Discount), false));
        rows.Add((Loc.T("الإجمالي", "Total"), Loc.Money(sale.Total), true));
        if (store.VatEnabled && receipt.ShowVatLines != false)
        {
            rows.Add((Loc.T("منها ضريبة القيمة المضافة", "Includes VAT"), Loc.Money(sale.Vat), false));
            rows.Add((Loc.T("الصافي قبل الضريبة", "Net before VAT"), Loc.Money(sale.Net), false));
        }
        rows.Add((Loc.T("طريقة الدفع", "Payment"), PayLabel(sale.Payment), false));
        if (sale.Paid > 0) rows.Add((Loc.T("المدفوع", "Paid"), Loc.Money(sale.Paid), false));
        if (sale.ChangeDue > 0) rows.Add((Loc.T("الباقي", "Change"), Loc.Money(sale.ChangeDue), false));
        doc.Blocks.Add(SummaryTable(rows));
        if (sale.Status == "voided") doc.Blocks.Add(Line(Loc.T("** فاتورة ملغاة **", "** VOIDED INVOICE **"), 12, true, TextAlignment.Center, rtl));
        var qr = QrImage(sale.Qr);
        if (qr is not null)
        {
            var img = new Image { Source = qr, Width = 110, Height = 110, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 6, 0, 4) };
            var block = new BlockUIContainer(img) { FlowDirection = rtl ? FlowDirection.RightToLeft : FlowDirection.LeftToRight };
            doc.Blocks.Add(block);
        }
        if (!string.IsNullOrWhiteSpace(sale.Note)) doc.Blocks.Add(Line(Loc.T("ملاحظة: ", "Note: ") + sale.Note, 9, false, TextAlignment.Center, rtl));
        var footer = rtl ? receipt.FooterAr : receipt.FooterEn;
        if (!string.IsNullOrWhiteSpace(footer)) doc.Blocks.Add(Line(footer, 9, false, TextAlignment.Center, rtl));
        doc.Blocks.Add(Line(Loc.T("شكراً لزيارتكم", "Thank you for your visit"), 9.5, true, TextAlignment.Center, rtl));
        return doc;
    }

    public static bool PrintReceipt(Window owner, SaleDetailResponse detail, SettingsData settings)
    {
        var dialog = new PrintDialog();
        if (dialog.ShowDialog() != true) return false;
        var widthSetting = settings.Receipt.Width == "58" ? 58 : 80;
        var thermalDip = widthSetting / 25.4 * 96.0;
        var width = dialog.PrintableAreaWidth > 100 ? Math.Min(thermalDip, dialog.PrintableAreaWidth) : thermalDip;
        var doc = BuildReceipt(detail, settings, width);
        doc.PageHeight = dialog.PrintableAreaHeight > 100 ? dialog.PrintableAreaHeight : 1200;
        doc.PageWidth = width;
        doc.ColumnWidth = width;
        dialog.PrintDocument(((IDocumentPaginatorSource)doc).DocumentPaginator, "SnS Receipt " + detail.Sale.Number);
        return true;
    }

    public static FlowDocument BuildReport(string title, DateTime from, DateTime to, ReportResponse report, SettingsData settings, double pageWidth, double pageHeight)
    {
        var rtl = Loc.IsArabic;
        var doc = new FlowDocument
        {
            FontFamily = Font,
            FontSize = 11,
            PagePadding = new Thickness(28),
            PageWidth = Math.Max(500, pageWidth),
            PageHeight = Math.Max(600, pageHeight),
            ColumnWidth = Math.Max(500, pageWidth),
            FlowDirection = rtl ? FlowDirection.RightToLeft : FlowDirection.LeftToRight,
        };
        doc.Blocks.Add(Line(settings.Seller.Name, 19, true, TextAlignment.Center, rtl));
        doc.Blocks.Add(Line(title, 16, true, TextAlignment.Center, rtl));
        doc.Blocks.Add(Line($"{from:yyyy-MM-dd} - {to:yyyy-MM-dd}", 11, false, TextAlignment.Center, rtl));
        if (!string.IsNullOrWhiteSpace(settings.Seller.Vat))
            doc.Blocks.Add(Line(Loc.T("الرقم الضريبي: ", "VAT No: ") + settings.Seller.Vat, 10, false, TextAlignment.Center, rtl));
        var s = report.Totals;
        doc.Blocks.Add(SummaryTable(new (string, string, bool)[]
        {
            (Loc.T("عدد الفواتير", "Invoices"), s.Count.ToString(), false),
            (Loc.T("الإجمالي قبل الخصم", "Gross sales"), Loc.Money(s.Gross), false),
            (Loc.T("الخصم", "Discounts"), Loc.Money(s.Discount), false),
            (Loc.T("المرتجعات", "Returns"), Loc.Money(s.Returns), false),
            (Loc.T("المبيعات بعد المرتجعات", "Net sales after returns"), Loc.Money(s.NetAfterReturns), true),
            (Loc.T("ضريبة القيمة المضافة", "VAT"), Loc.Money(s.Vat), false),
            (Loc.T("الصافي قبل الضريبة", "Net before VAT"), Loc.Money(s.Net), false),
        }));
        doc.Blocks.Add(Line(Loc.T("حسب طريقة الدفع", "By payment method"), 13, true, TextAlignment.Left, rtl));
        doc.Blocks.Add(ItemTable(report.ByPayment.Select((kv) => (PayLabel(kv.Key), "", Loc.Money(kv.Value)))));
        doc.Blocks.Add(Line(Loc.T("أكثر المنتجات مبيعاً", "Top products"), 13, true, TextAlignment.Left, rtl));
        doc.Blocks.Add(ItemTable(report.Top.Select((t) => (t.Name, t.QtyText, Loc.Money(t.Total)))));
        return doc;
    }

    public static bool PrintReport(Window owner, string title, DateTime from, DateTime to, ReportResponse report, SettingsData settings)
    {
        var dialog = new PrintDialog();
        if (dialog.ShowDialog() != true) return false;
        var doc = BuildReport(title, from, to, report, settings, dialog.PrintableAreaWidth, dialog.PrintableAreaHeight);
        dialog.PrintDocument(((IDocumentPaginatorSource)doc).DocumentPaginator, title);
        return true;
    }

    public static FlowDocument BuildTable(string title, string subtitle, IReadOnlyList<string> headers, IReadOnlyList<string[]> rows, SettingsData settings, double pageWidth, double pageHeight)
    {
        var rtl = Loc.IsArabic;
        var doc = new FlowDocument
        {
            FontFamily = Font,
            FontSize = 9,
            PagePadding = new Thickness(22),
            PageWidth = Math.Max(480, pageWidth),
            PageHeight = Math.Max(500, pageHeight),
            ColumnWidth = Math.Max(480, pageWidth),
            FlowDirection = rtl ? FlowDirection.RightToLeft : FlowDirection.LeftToRight,
        };
        doc.Blocks.Add(Line(settings.Seller.Name, 17, true, TextAlignment.Center, rtl));
        doc.Blocks.Add(Line(title, 14, true, TextAlignment.Center, rtl));
        if (!string.IsNullOrWhiteSpace(subtitle)) doc.Blocks.Add(Line(subtitle, 10, false, TextAlignment.Center, rtl));
        if (!string.IsNullOrWhiteSpace(settings.Seller.Vat))
            doc.Blocks.Add(Line(Loc.T("الرقم الضريبي: ", "VAT No: ") + settings.Seller.Vat, 9, false, TextAlignment.Center, rtl));
        var table = new Table { CellSpacing = 0, Margin = new Thickness(0, 8, 0, 6) };
        var colCount = Math.Max(1, headers.Count);
        for (var i = 0; i < colCount; i++) table.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
        var group = new TableRowGroup();
        var head = new TableRow { Background = Brushes.LightGray, FontWeight = FontWeights.SemiBold };
        foreach (var h in headers) head.Cells.Add(Cell(h, true));
        group.Rows.Add(head);
        foreach (var row in rows)
        {
            if (row.Length == 1 && row[0].Length == 0) continue;
            var tr = new TableRow();
            for (var i = 0; i < headers.Count; i++) tr.Cells.Add(Cell(i < row.Length ? row[i] : "", false));
            group.Rows.Add(tr);
        }
        table.RowGroups.Add(group);
        doc.Blocks.Add(table);
        doc.Blocks.Add(Line("SnS POS · " + Loc.T("كل عملية بيع واضحة", "Every sale, clearly managed"), 8, false, TextAlignment.Center, rtl));
        return doc;

        static TableCell Cell(string text, bool bold) => new(new Paragraph(new Run(text ?? "")
        {
            FontWeight = bold ? FontWeights.Bold : FontWeights.Normal,
            FontSize = bold ? 9.5 : 8.8,
        })
        {
            TextAlignment = TextAlignment.Center,
            Margin = new Thickness(1, 2, 1, 2),
        })
        { BorderBrush = Brushes.Gray, BorderThickness = new Thickness(0.4) };
    }

    public static bool PrintTable(Window owner, string title, string subtitle, IReadOnlyList<string> headers, IReadOnlyList<string[]> rows, SettingsData settings)
    {
        var dialog = new PrintDialog();
        if (dialog.ShowDialog() != true) return false;
        var doc = BuildTable(title, subtitle, headers, rows, settings, dialog.PrintableAreaWidth, dialog.PrintableAreaHeight);
        dialog.PrintDocument(((IDocumentPaginatorSource)doc).DocumentPaginator, title);
        return true;
    }

    public static bool PrintClosing(Window owner, CashSession s, SettingsData settings)
    {
        var rows = new List<string[]>
        {
            new[] { Loc.T("الافتتاحي", "Opening"), Loc.Money(s.Opening) },
            new[] { Loc.T("مبيعات النقد", "Cash sales"), Loc.Money(s.CashSales) },
            new[] { Loc.T("مبيعات البطاقة", "Card sales"), Loc.Money(s.CardSales) },
            new[] { Loc.T("مرتجعات نقدية", "Cash refunds"), Loc.Money(s.CashRefunds) },
            new[] { Loc.T("المصروفات", "Expenses"), Loc.Money(s.Expenses) },
            new[] { Loc.T("إجمالي المبيعات", "Sales total"), Loc.Money(s.Total) },
            new[] { Loc.T("ضريبة القيمة المضافة", "VAT"), Loc.Money(s.Vat) },
            new[] { Loc.T("النقد المتوقع", "Expected cash"), Loc.Money(s.ExpectedValue) },
            new[] { Loc.T("النقد المعدود", "Counted cash"), Loc.Money(s.CountedValue) },
            new[] { Loc.T("الفرق", "Difference"), Loc.Money(s.DifferenceValue) },
        };
        var subtitle = $"{s.Register} · {s.OpenedText} → {s.ClosedText}";
        return PrintTable(owner, Loc.T("تقرير إغلاق الصندوق", "Register closing report"), subtitle,
            new[] { Loc.T("البند", "Item"), Loc.T("المبلغ", "Amount") }, rows, settings);
    }
}
