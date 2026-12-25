using System.IO;
using System.Printing;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using QRCoder;

namespace SnSPos.Native.Services;

public static class PrintService
{
    public const double A4Width = 793.7;
    public const double A4Height = 1122.5;

    private static FontFamily Font => new("Segoe UI, Noto Naskh Arabic, Arial");

    private static string PayLabel(string method, bool rtl) => method switch
    {
        "cash" => rtl ? "نقداً" : "Cash",
        "card" => rtl ? "بطاقة" : "Card",
        "mada" => "mada",
        "transfer" => rtl ? "تحويل" : "Transfer",
        "credit" => rtl ? "آجل" : "Credit",
        "split" => rtl ? "دفع مقسم" : "Split",
        "account" => rtl ? "على الحساب" : "On account",
        _ => string.IsNullOrWhiteSpace(method) ? (rtl ? "أخرى" : "Other") : method,
    };

    private static string PayLabel(string method) => PayLabel(method, Loc.IsArabic);

    public static double MmToDip(double mm) => mm / 25.4 * 96.0;

    private static BitmapImage? ImageFromDataUrl(string? data)
    {
        if (string.IsNullOrWhiteSpace(data)) return null;
        var comma = data.IndexOf(',');
        if (!data.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase) || comma < 0) return null;
        try
        {
            var bytes = Convert.FromBase64String(data[(comma + 1)..]);
            var image = new BitmapImage();
            using var ms = new MemoryStream(bytes);
            image.BeginInit();
            image.CacheOption = BitmapCacheOption.OnLoad;
            image.StreamSource = ms;
            image.EndInit();
            image.Freeze();
            return image;
        }
        catch { return null; }
    }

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

    // ---------- queue resolution and silent/dialog printing ----------

    private static bool TryResolveQueue(string? printerName, out PrintQueue? queue, out string error)
    {
        queue = null; error = "";
        try
        {
            var server = new LocalPrintServer();
            if (!string.IsNullOrWhiteSpace(printerName))
            {
                try { queue = server.GetPrintQueue(printerName); return queue is not null; }
                catch
                {
                    error = Loc.T($"الطابعة \"{printerName}\" غير متاحة. راجع إعدادات الطابعات في Windows.", $"Printer \"{printerName}\" is not available. Check printers in Windows settings.");
                    return false;
                }
            }
            queue = server.DefaultPrintQueue;
            if (queue is null)
            {
                error = Loc.T("لا توجد طابعة افتراضية في Windows.", "No default printer in Windows.");
                return false;
            }
            return true;
        }
        catch (Exception ex) { error = ex.Message; return false; }
    }

    /// <summary>Print a FlowDocument to a chosen Windows printer, or the Windows default printer.</summary>
    public static bool TryPrint(FlowDocument doc, string jobName, out string error, string? printerName = null, bool fitHeightToPage = false)
    {
        error = "";
        try
        {
            if (!TryResolveQueue(printerName, out var queue, out var qerr)) { error = qerr; return false; }
            var dialog = new PrintDialog { PrintQueue = queue };
            if (fitHeightToPage && dialog.PrintableAreaHeight > 100) doc.PageHeight = dialog.PrintableAreaHeight;
            var paginator = ((IDocumentPaginatorSource)doc).DocumentPaginator;
            if (fitHeightToPage && dialog.PrintableAreaHeight > 100) paginator.PageSize = new Size(doc.PageWidth, dialog.PrintableAreaHeight);
            dialog.PrintDocument(paginator, jobName);
            return true;
        }
        catch (Exception ex) { error = ex.Message; return false; }
    }

    /// <summary>Print with the selected printer in the background. Falls back to the Windows print dialog.</summary>
    public static bool Print(FlowDocument doc, string jobName, string? printerName = null, bool fitHeightToPage = false, bool showError = true)
    {
        if (TryPrint(doc, jobName, out var error, printerName, fitHeightToPage)) return true;
        if (!App.SelfTest)
        {
            if (showError && !string.IsNullOrWhiteSpace(error))
                MessageBox.Show(error, Loc.T("تعذرت الطباعة", "Print did not start"), MessageBoxButton.OK, MessageBoxImage.Warning);
            var dialog = new PrintDialog();
            if (dialog.ShowDialog() != true) return false;
            dialog.PrintDocument(((IDocumentPaginatorSource)doc).DocumentPaginator, jobName);
            return true;
        }
        return false;
    }

    // ---------- flow document pieces ----------

    private static Paragraph Line(string text, double size = 11, bool bold = false, TextAlignment align = TextAlignment.Left, bool rtl = false, double spacing = 1)
        => new(new Run(text) { FontSize = size, FontWeight = bold ? FontWeights.Bold : FontWeights.Normal })
        {
            TextAlignment = align,
            FlowDirection = rtl ? FlowDirection.RightToLeft : FlowDirection.LeftToRight,
            Margin = new Thickness(0, 1 * spacing, 0, 1 * spacing),
            LineHeight = size * 1.35 + (spacing - 1) * 3,
        };

    private static Table ItemTable(IEnumerable<(string Name, string Qty, string Total)> rows, double spacing = 1, double size = 10.5)
    {
        var table = new Table { CellSpacing = 0, Margin = new Thickness(0, 4 * spacing, 0, 4 * spacing) };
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

        TableCell Cell(string text, TextAlignment align) => new(new Paragraph(new Run(text) { FontSize = size })
        {
            TextAlignment = align,
            Margin = new Thickness(1, 1.5 * spacing, 1, 1.5 * spacing),
        });
    }

    private static Table ReceiptItemTable(IEnumerable<(string Name, string Qty, string Price, string Total)> rows, double spacing = 1, double size = 10.5)
    {
        var table = new Table { CellSpacing = 0, Margin = new Thickness(0, 4 * spacing, 0, 4 * spacing) };
        table.Columns.Add(new TableColumn { Width = new GridLength(1.55, GridUnitType.Star) });
        table.Columns.Add(new TableColumn { Width = new GridLength(0.45, GridUnitType.Star) });
        table.Columns.Add(new TableColumn { Width = new GridLength(0.75, GridUnitType.Star) });
        table.Columns.Add(new TableColumn { Width = new GridLength(0.8, GridUnitType.Star) });
        var group = new TableRowGroup();
        foreach (var row in rows)
        {
            var tr = new TableRow();
            tr.Cells.Add(Cell(row.Name, TextAlignment.Left));
            tr.Cells.Add(Cell(row.Qty, TextAlignment.Center));
            tr.Cells.Add(Cell(row.Price, TextAlignment.Right));
            tr.Cells.Add(Cell(row.Total, TextAlignment.Right, true));
            group.Rows.Add(tr);
        }
        table.RowGroups.Add(group);
        return table;

        TableCell Cell(string text, TextAlignment align, bool bold = false) => new(new Paragraph(new Run(text) { FontSize = size, FontWeight = bold ? FontWeights.Bold : FontWeights.Normal })
        {
            TextAlignment = align,
            Margin = new Thickness(1, 1.5 * spacing, 1, 1.5 * spacing),
        });
    }

    private static Table SummaryTable(IEnumerable<(string Label, string Value, bool Bold)> rows, double spacing = 1, double size = 11)
    {
        var table = new Table { CellSpacing = 0, Margin = new Thickness(0, 4 * spacing, 0, 4 * spacing) };
        table.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
        table.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
        var group = new TableRowGroup();
        foreach (var row in rows)
        {
            var tr = new TableRow();
            tr.Cells.Add(new TableCell(new Paragraph(new Run(row.Label) { FontWeight = row.Bold ? FontWeights.Bold : FontWeights.Normal, FontSize = row.Bold ? size + 1 : size }) { Margin = new Thickness(1, 1.5 * spacing, 1, 1.5 * spacing) }));
            tr.Cells.Add(new TableCell(new Paragraph(new Run(row.Value) { FontWeight = row.Bold ? FontWeights.Bold : FontWeights.Normal, FontSize = row.Bold ? size + 1 : size }) { TextAlignment = TextAlignment.Right, Margin = new Thickness(1, 1.5 * spacing, 1, 1.5 * spacing) }));
            group.Rows.Add(tr);
        }
        table.RowGroups.Add(group);
        return table;
    }

    private static TextAlignment AlignFor(string? align, bool rtl) => align switch
    {
        "start" => rtl ? TextAlignment.Right : TextAlignment.Left,
        "end" => rtl ? TextAlignment.Left : TextAlignment.Right,
        _ => TextAlignment.Center,
    };

    public static string BarcodeText(string? source)
    {
        var raw = (source ?? "").Trim().ToUpperInvariant();
        var clean = new string(raw.Where((c) => (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || "-. $/+%".Contains(c)).ToArray());
        return clean.Length > 40 ? clean[..40] : clean;
    }

    private static InlineUIContainer CenteredImage(Image image, TextAlignment align)
    {
        image.HorizontalAlignment = align == TextAlignment.Center ? HorizontalAlignment.Center : align == TextAlignment.Left ? HorizontalAlignment.Left : HorizontalAlignment.Right;
        return new InlineUIContainer(image) { BaselineAlignment = BaselineAlignment.Center };
    }

    /// <summary>Build the receipt FlowDocument with the receipt designer options.</summary>
    public static FlowDocument BuildReceipt(SaleDetailResponse detail, SettingsData settings, double pageWidth, bool duplicate = false)
    {
        var sale = detail.Sale;
        var receipt = settings.Receipt;
        var langAr = receipt.Lang == "ar" || (receipt.Lang != "en" && Loc.IsArabic);
        var rtl = langAr;
        var a4 = string.Equals(receipt.Width, "a4", StringComparison.OrdinalIgnoreCase);
        var sizeScale = receipt.Font == "s" ? 0.88 : receipt.Font == "l" ? 1.16 : 1.0;
        var spacing = receipt.Spacing == "tight" ? 0.7 : receipt.Spacing == "wide" ? 1.45 : 1.0;
        double S(double size) => size * sizeScale;

        var doc = new FlowDocument
        {
            FontFamily = Font,
            FontSize = S(10.5),
            PagePadding = new Thickness(a4 ? 34 : 6),
            PageWidth = Math.Max(180, pageWidth),
            ColumnWidth = Math.Max(180, pageWidth),
            FlowDirection = rtl ? FlowDirection.RightToLeft : FlowDirection.LeftToRight,
        };
        if (a4) doc.PageHeight = A4Height;

        var seller = settings.Seller;
        var store = settings.Store;
        var align = AlignFor(receipt.Align, rtl);
        var titleAlign = a4 && align == TextAlignment.Center ? TextAlignment.Left : align;
        var logoPos = receipt.LogoPos is "start" or "end" ? receipt.LogoPos : "center";
        var logoAlign = logoPos == "start" ? (rtl ? TextAlignment.Right : TextAlignment.Left) : logoPos == "end" ? (rtl ? TextAlignment.Left : TextAlignment.Right) : TextAlignment.Center;

        // Logo
        if (receipt.ShowLogo)
        {
            var logo = ImageFromDataUrl(seller.Logo);
            if (logo is not null)
            {
                var image = new Image { Source = logo, Height = a4 ? 56 : 40, Stretch = Stretch.Uniform, Margin = new Thickness(0, 0, 0, 3) };
                if (logoAlign == TextAlignment.Center) image.HorizontalAlignment = HorizontalAlignment.Center;
                else if (logoAlign == TextAlignment.Left) image.HorizontalAlignment = HorizontalAlignment.Left;
                else image.HorizontalAlignment = HorizontalAlignment.Right;
                var block = new BlockUIContainer(image) { FlowDirection = rtl ? FlowDirection.RightToLeft : FlowDirection.LeftToRight, Margin = new Thickness(0) };
                doc.Blocks.Add(block);
            }
        }

        // Store name, header and contact details
        var storeName = string.IsNullOrWhiteSpace(seller.Name) ? "SnS POS" : seller.Name;
        if (a4) doc.Blocks.Add(Line(storeName, S(19), true, TextAlignment.Left, rtl, spacing));
        else doc.Blocks.Add(Line(storeName, S(15), true, align, rtl, spacing));
        var header = langAr ? receipt.HeaderAr : receipt.HeaderEn;
        if (!string.IsNullOrWhiteSpace(header)) doc.Blocks.Add(Line(header, S(9.5), false, a4 ? TextAlignment.Left : align, rtl, spacing));
        var address = string.IsNullOrWhiteSpace(seller.Address)
            ? string.Join(langAr ? "، " : ", ", new[] { seller.Street, seller.District, seller.City }.Where((x) => !string.IsNullOrWhiteSpace(x)))
            : seller.Address;
        if (receipt.ShowAddress && !string.IsNullOrWhiteSpace(address)) doc.Blocks.Add(Line(address, S(9), false, a4 ? TextAlignment.Left : align, rtl, spacing));
        var phone = !string.IsNullOrWhiteSpace(receipt.Phone) ? receipt.Phone : (!string.IsNullOrWhiteSpace(store.Phone) ? store.Phone : "");
        if (receipt.ShowPhone && !string.IsNullOrWhiteSpace(phone)) doc.Blocks.Add(Line((langAr ? "هاتف: " : "Tel: ") + phone, S(9), false, a4 ? TextAlignment.Left : align, rtl, spacing));
        if (receipt.ShowEmail && !string.IsNullOrWhiteSpace(store.Email)) doc.Blocks.Add(Line(store.Email, S(9), false, a4 ? TextAlignment.Left : align, rtl, spacing));
        var legal = new List<string>();
        if (receipt.ShowVatNo && !string.IsNullOrWhiteSpace(seller.Vat)) legal.Add((langAr ? "الرقم الضريبي: " : "VAT No: ") + seller.Vat);
        if (receipt.ShowCrn && !string.IsNullOrWhiteSpace(seller.Crn)) legal.Add((langAr ? "السجل التجاري: " : "CRN: ") + seller.Crn);
        if (legal.Count > 0) doc.Blocks.Add(Line(string.Join("   |   ", legal), S(8.5), false, a4 ? TextAlignment.Left : align, rtl, spacing));

        if (!a4)
        {
            doc.Blocks.Add(Line("--------------------------------", S(8.5), false, TextAlignment.Center, rtl, spacing));
        }
        else
        {
            doc.Blocks.Add(new Paragraph { Margin = new Thickness(0, 2, 0, 4), BorderBrush = Brushes.DimGray, BorderThickness = new Thickness(0, 0, 0, 0.8) });
        }

        // Invoice title and number
        var isReturn = string.Equals(sale.Kind, "return", StringComparison.OrdinalIgnoreCase);
        var title = isReturn
            ? (langAr ? "إشعار مرتجع" : "REFUND RECEIPT")
            : duplicate ? (langAr ? "نسخة من الفاتورة" : "RECEIPT COPY")
            : (langAr ? "فاتورة ضريبية مبسطة" : "SIMPLIFIED TAX INVOICE");
        doc.Blocks.Add(Line(title, S(11.5), true, titleAlign, rtl, spacing));
        var invoiceNo = sale.Number;
        doc.Blocks.Add(Line((langAr ? "رقم الفاتورة: " : "Invoice No: ") + invoiceNo, S(9.5), false, a4 ? TextAlignment.Left : align, rtl, spacing));

        // Optional Code 128 barcode of the invoice number
        var barcodeText = BarcodeText(sale.Number);
        if (receipt.ShowBarcode && barcodeText.Length > 0)
        {
            var aspect = Code128.AspectRatio(barcodeText, 40);
            var width = Math.Min(a4 ? 240 : Math.Max(120, pageWidth - 24), 280);
            var image = new Image
            {
                Source = Code128.Image(barcodeText),
                Width = width,
                Height = Math.Min(46, width / Math.Max(1.5, aspect)),
                Stretch = Stretch.Fill,
                Margin = new Thickness(0, 2, 0, 0),
                HorizontalAlignment = HorizontalAlignment.Center,
            };
            doc.Blocks.Add(new BlockUIContainer(image) { Margin = new Thickness(0, 2, 0, 2) });
            doc.Blocks.Add(Line(barcodeText, S(8), false, TextAlignment.Center, rtl, spacing));
        }

        // Date, time, hijri, branch, cashier, customer, note
        var when = DateTimeOffset.FromUnixTimeMilliseconds(sale.Ts <= 0 ? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() : sale.Ts).ToLocalTime();
        var meta = new List<string>
        {
            (langAr ? "التاريخ: " : "Date: ") + when.ToString("dd/MM/yyyy"),
            (langAr ? "الوقت: " : "Time: ") + when.ToString("HH:mm"),
        };
        doc.Blocks.Add(Line(string.Join("   |   ", meta), S(9), false, a4 ? TextAlignment.Left : align, rtl, spacing));
        if (receipt.ShowHijri && !string.IsNullOrWhiteSpace(sale.Hijri)) doc.Blocks.Add(Line((langAr ? "التاريخ الهجري: " : "Hijri: ") + sale.Hijri, S(9), false, a4 ? TextAlignment.Left : align, rtl, spacing));
        if (receipt.ShowBranch && !string.IsNullOrWhiteSpace(seller.BranchName)) doc.Blocks.Add(Line((langAr ? "الفرع: " : "Branch: ") + seller.BranchName, S(9), false, a4 ? TextAlignment.Left : align, rtl, spacing));
        if (receipt.ShowCashier && !string.IsNullOrWhiteSpace(sale.Cashier)) doc.Blocks.Add(Line((langAr ? "الكاشير: " : "Cashier: ") + sale.Cashier, S(9), false, a4 ? TextAlignment.Left : align, rtl, spacing));
        if (receipt.ShowCustomer && detail.Customer is not null) doc.Blocks.Add(Line((langAr ? "العميل: " : "Customer: ") + detail.Customer.Name, S(9), false, a4 ? TextAlignment.Left : align, rtl, spacing));
        if (!string.IsNullOrWhiteSpace(sale.Note)) doc.Blocks.Add(Line((langAr ? "ملاحظة: " : "Note: ") + sale.Note, S(8.5), false, a4 ? TextAlignment.Left : align, rtl, spacing));

        // Items
        string NameOf(SaleItem i) => langAr ? (string.IsNullOrWhiteSpace(i.NameAr) ? i.NameEn : i.NameAr) : (string.IsNullOrWhiteSpace(i.NameEn) ? i.NameAr : i.NameEn);
        doc.Blocks.Add(ReceiptItemTable(detail.Items.Select((i) => (NameOf(i), Loc.Qty(i.Qty), Loc.Money(i.Price), Loc.Money(i.LineTotal))), spacing, S(10)));
        if (!a4) doc.Blocks.Add(Line("--------------------------------", S(8.5), false, TextAlignment.Center, rtl, spacing));

        // Totals
        var showVat = receipt.ShowVatLines && sale.Vat > 0;
        var net = sale.Net > 0 || sale.Vat > 0 ? sale.Net : Math.Max(0, sale.Total - sale.Vat);
        var rows = new List<(string, string, bool)>
        {
            (langAr ? "الإجمالي قبل الخصم" : "Subtotal", Loc.Money(sale.Gross > 0 ? sale.Gross : sale.Total + sale.Discount), false),
        };
        if (sale.Discount > 0) rows.Add((langAr ? "الخصم" : "Discount", "-" + Loc.Money(sale.Discount), false));
        if (showVat)
        {
            rows.Add((langAr ? "الصافي قبل الضريبة" : "Net before VAT", Loc.Money(net), false));
            rows.Add((langAr ? "ضريبة القيمة المضافة" : "VAT", Loc.Money(sale.Vat), false));
        }
        rows.Add((langAr ? "الإجمالي" : "TOTAL", Loc.Money(sale.Total), true));
        var credit = sale.Payment == "credit";
        if (receipt.ShowPayment && !credit)
        {
            rows.Add((langAr ? "طريقة الدفع" : "Payment", PayLabel(sale.Payment, rtl), false));
            if (sale.Paid > 0 && sale.Payment != "credit") rows.Add((langAr ? "المدفوع" : "Paid", Loc.Money(sale.Paid), false));
            if (sale.ChangeDue > 0) rows.Add((langAr ? "الباقي" : "Change", Loc.Money(sale.ChangeDue), false));
        }
        if (credit) rows.Add((langAr ? "آجل" : "Credit", Loc.Money(sale.Total), true));
        doc.Blocks.Add(SummaryTable(rows, spacing, S(10.5)));

        // ZATCA QR code (always printed when present)
        var qr = QrImage(sale.Qr);
        if (qr is not null)
        {
            var img = new Image { Source = qr, Width = a4 ? 120 : 105, Height = a4 ? 120 : 105, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 5, 0, 3) };
            doc.Blocks.Add(new BlockUIContainer(img) { FlowDirection = rtl ? FlowDirection.RightToLeft : FlowDirection.LeftToRight });
        }

        if (sale.Status == "voided") doc.Blocks.Add(Line(langAr ? "** فاتورة ملغاة **" : "** VOIDED INVOICE **", S(12), true, TextAlignment.Center, rtl, spacing));

        var thankYou = langAr ? (string.IsNullOrWhiteSpace(receipt.ThankYouAr) ? receipt.FooterAr : receipt.ThankYouAr) : (string.IsNullOrWhiteSpace(receipt.ThankYouEn) ? receipt.FooterEn : receipt.ThankYouEn);
        if (!string.IsNullOrWhiteSpace(thankYou)) doc.Blocks.Add(Line(thankYou, S(9.5), true, a4 ? TextAlignment.Left : align, rtl, spacing));
        var footer = langAr ? receipt.FooterAr : receipt.FooterEn;
        if (!string.IsNullOrWhiteSpace(footer) && footer != thankYou) doc.Blocks.Add(Line(footer, S(8.5), false, a4 ? TextAlignment.Left : align, rtl, spacing));
        return doc;
    }

    /// <summary>Build a receipt FlowDocument for the given settings (width applies to 80/58mm thermal printers).</summary>
    public static FlowDocument BuildReceiptFor(SaleDetailResponse detail, SettingsData settings, bool duplicate = false)
    {
        var a4 = string.Equals(settings.Receipt.Width, "a4", StringComparison.OrdinalIgnoreCase);
        var width = a4 ? A4Width : MmToDip(settings.Receipt.Width == "58" ? 58 : 80);
        return BuildReceipt(detail, settings, width, duplicate);
    }

    public static bool PrintReceipt(Window owner, SaleDetailResponse detail, SettingsData settings, bool duplicate = false)
    {
        var a4 = string.Equals(settings.Receipt.Width, "a4", StringComparison.OrdinalIgnoreCase);
        var doc = BuildReceiptFor(detail, settings, duplicate);
        var job = (duplicate ? Loc.T("نسخة إيصال ", "Receipt copy ") : Loc.T("إيصال ", "Receipt ")) + detail.Sale.Number;
        return Print(doc, job, null, fitHeightToPage: !a4);
    }

    /// <summary>Print a sample receipt to a specific Windows printer (used by the printer manager test button).</summary>
    public static bool PrintSampleTo(string? printerName, SettingsData settings)
    {
        var detail = SampleDetail(Loc.T("كاشير", "Cashier"));
        var doc = BuildReceiptFor(detail, settings);
        var a4 = string.Equals(settings.Receipt.Width, "a4", StringComparison.OrdinalIgnoreCase);
        return Print(doc, Loc.T("طباعة اختبار", "Test print"), printerName, fitHeightToPage: !a4);
    }

    public static SaleDetailResponse SampleDetail(string cashier, string number = "SNS-000123")
    {
        return new SaleDetailResponse
        {
            Sale = new Sale
            {
                Id = 0, Number = number, Ts = DateTimeOffset.Now.ToUnixTimeMilliseconds(), Gross = 11500, Discount = 500,
                Net = 9565, Vat = 1435, Total = 11000, Payment = "cash", Paid = 12000, ChangeDue = 1000,
                Cashier = cashier, Status = "completed", Kind = "sale",
            },
            Items = new List<SaleItem>
            {
                new() { NameAr = "قهوة عربية", NameEn = "Arabic coffee", Qty = 2, Price = 2500, LineTotal = 5000, LineNet = 4348, LineVat = 652 },
                new() { NameAr = "تمر سكري", NameEn = "Sukkari dates", Qty = 1, Price = 6500, LineTotal = 6500, LineNet = 5652, LineVat = 848 },
            },
        };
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
        var doc = BuildReport(title, from, to, report, settings, A4Width, A4Height);
        return Print(doc, title);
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

    public static bool PrintTable(Window owner, string title, string subtitle, IReadOnlyList<string> headers, IReadOnlyList<string[]> rows, SettingsData settings, string? printerName = null)
    {
        var doc = BuildTable(title, subtitle, headers, rows, settings, A4Width, A4Height);
        return Print(doc, title, printerName);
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
