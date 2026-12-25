using System.IO;
using System.Printing;
using System.Text;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using QRCoder;

namespace SnSPos.Native.Services;

/// <summary>Draws a dashed horizontal rule inside a receipt FlowDocument.</summary>
public sealed class DashedRule : FrameworkElement
{
    public Brush Brush { get; set; } = Brushes.Black;
    public double Thickness { get; set; } = 0.8;

    protected override void OnRender(DrawingContext dc)
    {
        var pen = new Pen(Brush, Thickness)
        {
            DashStyle = new DashStyle(new[] { 4.0, 3.0 }, 0),
            DashCap = PenLineCap.Flat,
        };
        var y = ActualHeight / 2;
        dc.DrawLine(pen, new Point(0, y), new Point(ActualWidth, y));
    }
}

public static class PrintService
{
    public const double A4Width = 793.7;
    public const double A4Height = 1122.5;

    private static FontFamily Font => new("Segoe UI, Noto Naskh Arabic, Tahoma, Arial");
    private static readonly Brush SoftLine = new SolidColorBrush(Color.FromRgb(0xC9, 0xC7, 0xBD));
    private static readonly Brush HeaderFill = new SolidColorBrush(Color.FromRgb(0xF1, 0xF0, 0xEA));
    private static readonly Brush LabelInk = new SolidColorBrush(Color.FromRgb(0x44, 0x4A, 0x48));
    private static readonly Brush VoidRed = new SolidColorBrush(Color.FromRgb(0xB3, 0x36, 0x2B));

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

    /// <summary>Builds the QR image for the ZATCA payload text (base64 TLV), the same payload the printers receive.</summary>
    public static BitmapImage? QrImage(string? payload)
    {
        if (string.IsNullOrWhiteSpace(payload)) return null;
        try
        {
            using var gen = new QRCodeGenerator();
            using var data = gen.CreateQrCode(payload, QRCodeGenerator.ECCLevel.M);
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
                SnSPos.Native.Views.Ui.Alert(Application.Current?.Windows.OfType<Window>().FirstOrDefault((w) => w.IsActive), error, Loc.T("تعذرت الطباعة", "Print did not start"), error: true);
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

    // ---------- receipt content ----------

    private sealed class ReceiptView
    {
        public bool LangAr = true;
        public bool A4;
        public bool Modern;
        public double Spacing = 1;
        public double S(double size) => size;
        public Func<double, double> Scale = (x) => x;
        public TextAlignment HeaderAlign = TextAlignment.Center;
        public TextAlignment StartAlign = TextAlignment.Left;
        public TextAlignment EndAlign = TextAlignment.Right;
        public FlowDirection TextDir = FlowDirection.LeftToRight;
        public string StoreName = "";
        public string HeaderText = "";
        public string Address = "";
        public string Phone = "";
        public string Email = "";
        public string VatNo = "";
        public string Crn = "";
        public string Title = "";
        public string InvoiceNo = "";
        public string CopyLabel = "";
        public string DateText = "";
        public string TimeText = "";
        public string Hijri = "";
        public string BranchText = "";
        public string Cashier = "";
        public string Customer = "";
        public string Note = "";
        public string ThankYou = "";
        public string Footer = "";
        public string Barcode = "";
        public string Qr = "";
        public string Payment = "";
        public string PaymentMethod = "";
        public long Paid;
        public bool ShowPaid;
        public long ChangeDue;
        public bool Voided;
        public List<(string Name, string Qty, string Price, string Total)> Items = new();
        public List<(string Label, string Value, bool Bold)> Totals = new();
        public string ItemHeaderProduct = "";
        public string ItemHeaderQty = "";
        public string ItemHeaderPrice = "";
        public string ItemHeaderTotal = "";
    }

    private static ReceiptView BuildView(SaleDetailResponse detail, SettingsData settings, bool duplicate)
    {
        var sale = detail.Sale;
        var receipt = settings.Receipt;
        var seller = settings.Seller;
        var store = settings.Store;
        var langAr = receipt.Lang == "ar" || (receipt.Lang != "en" && Loc.IsArabic);
        var visual = FlowDirection.LeftToRight;
        var rtl = langAr;
        var a4 = string.Equals(receipt.Width, "a4", StringComparison.OrdinalIgnoreCase);
        var sizeScale = receipt.Font == "s" ? 0.88 : receipt.Font == "l" ? 1.16 : 1.0;
        var v = new ReceiptView
        {
            LangAr = langAr, A4 = a4, Modern = string.Equals(receipt.Layout, "modern", StringComparison.OrdinalIgnoreCase),
            Spacing = receipt.Spacing == "tight" ? 0.72 : receipt.Spacing == "wide" ? 1.42 : 1.0,
            Scale = (size) => size * sizeScale,
            HeaderAlign = AlignFor(receipt.Align, rtl),
            StartAlign = rtl ? TextAlignment.Right : TextAlignment.Left,
            EndAlign = rtl ? TextAlignment.Left : TextAlignment.Right,
            TextDir = visual,
            StoreName = string.IsNullOrWhiteSpace(seller.Name) ? "SnS POS" : seller.Name,
            HeaderText = langAr ? receipt.HeaderAr : receipt.HeaderEn,
            Address = string.IsNullOrWhiteSpace(seller.Address)
                ? string.Join(langAr ? "، " : ", ", new[] { seller.Street, seller.District, seller.City }.Where((x) => !string.IsNullOrWhiteSpace(x)))
                : seller.Address,
            Phone = !string.IsNullOrWhiteSpace(receipt.Phone) ? receipt.Phone : (store.Phone ?? ""),
            Email = store.Email ?? "",
            VatNo = seller.Vat ?? "",
            Crn = seller.Crn ?? "",
            InvoiceNo = sale.Number ?? "",
            Hijri = sale.Hijri ?? "",
            BranchText = seller.BranchName ?? "",
            Cashier = sale.Cashier ?? "",
            Customer = detail.Customer?.Name ?? "",
            Note = sale.Note ?? "",
            Barcode = receipt.ShowBarcode ? BarcodeText(sale.Number) : "",
            Qr = sale.Qr ?? "",
            Payment = PayLabel(sale.Payment, rtl),
            PaymentMethod = sale.Payment ?? "",
            Paid = sale.Paid,
            ShowPaid = sale.Paid > 0,
            ChangeDue = sale.ChangeDue,
            Voided = sale.Status == "voided",
        };
        var isReturn = string.Equals(sale.Kind, "return", StringComparison.OrdinalIgnoreCase);
        v.Title = isReturn
            ? (langAr ? "إشعار مرتجع" : "REFUND RECEIPT")
            : duplicate ? (langAr ? "نسخة من الفاتورة" : "RECEIPT COPY")
            : (langAr ? "فاتورة ضريبية مبسطة" : "SIMPLIFIED TAX INVOICE");
        v.CopyLabel = duplicate && v.Title != (langAr ? "نسخة من الفاتورة" : "RECEIPT COPY")
            ? (langAr ? "نسخة مكررة" : "DUPLICATE") : "";
        var when = DateTimeOffset.FromUnixTimeMilliseconds(sale.Ts <= 0 ? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() : sale.Ts).ToLocalTime();
        v.DateText = when.ToString("dd/MM/yyyy");
        v.TimeText = when.ToString("HH:mm");

        var showVat = receipt.ShowVatLines && sale.Vat > 0;
        var net = sale.Net > 0 || sale.Vat > 0 ? sale.Net : Math.Max(0, sale.Total - sale.Vat);
        v.Totals.Add((langAr ? "الإجمالي قبل الخصم" : "Subtotal", Loc.Money(sale.Gross > 0 ? sale.Gross : sale.Total + sale.Discount), false));
        if (sale.Discount > 0) v.Totals.Add((langAr ? "الخصم" : "Discount", "-" + Loc.Money(sale.Discount), false));
        if (showVat)
        {
            v.Totals.Add((langAr ? "الصافي قبل الضريبة" : "Net before VAT", Loc.Money(net), false));
            v.Totals.Add((langAr ? "ضريبة القيمة المضافة" : "VAT", Loc.Money(sale.Vat), false));
        }
        v.Totals.Add((langAr ? "الإجمالي" : "TOTAL", Loc.Money(sale.Total), true));

        string NameOf(SaleItem i) => langAr ? (string.IsNullOrWhiteSpace(i.NameAr) ? i.NameEn : i.NameAr) : (string.IsNullOrWhiteSpace(i.NameEn) ? i.NameAr : i.NameEn);
        foreach (var item in detail.Items)
            v.Items.Add((NameOf(item), Loc.Qty(item.Qty), Loc.Money(item.Price), Loc.Money(item.LineTotal)));

        v.ItemHeaderProduct = langAr ? "الصنف" : "Product";
        v.ItemHeaderQty = langAr ? "الكمية" : "Qty";
        v.ItemHeaderPrice = langAr ? "سعر الوحدة" : "Unit price";
        v.ItemHeaderTotal = langAr ? "الإجمالي" : "Total";

        var thankYou = langAr ? (string.IsNullOrWhiteSpace(receipt.ThankYouAr) ? receipt.FooterAr : receipt.ThankYouAr) : (string.IsNullOrWhiteSpace(receipt.ThankYouEn) ? receipt.FooterEn : receipt.ThankYouEn);
        v.ThankYou = thankYou ?? "";
        var footer = langAr ? receipt.FooterAr : receipt.FooterEn;
        v.Footer = string.IsNullOrWhiteSpace(footer) || footer == thankYou ? "" : footer!;
        return v;
    }

    private static Run TextRun(string text, double size, bool bold = false, Brush? brush = null, bool ltr = false)
    {
        var run = new Run(text) { FontSize = size, FontWeight = bold ? FontWeights.Bold : FontWeights.Normal };
        if (brush is not null) run.Foreground = brush;
        if (ltr) run.FlowDirection = FlowDirection.LeftToRight;
        return run;
    }

    private static Paragraph Para(Inline content, TextAlignment align, double size, double spacing = 1.0, double top = 0, double bottom = 0)
        => new(content)
        {
            TextAlignment = align,
            Margin = new Thickness(0, top * spacing, 0, bottom * spacing),
            LineHeight = size * 1.32 + (spacing - 1) * 2,
        };

    private static void AddRule(FlowDocument doc, double width, double top = 4, double bottom = 4)
        => doc.Blocks.Add(new BlockUIContainer(new DashedRule { Width = width, Height = 7, Brush = Brushes.Black, Thickness = 0.8, FlowDirection = FlowDirection.LeftToRight })
        {
            Margin = new Thickness(0, top, 0, bottom),
            FlowDirection = FlowDirection.LeftToRight,
        });

    private static void AddBlock(FlowDocument doc, FrameworkElement element, Thickness? margin = null)
    {
        element.HorizontalAlignment = HorizontalAlignment.Center;
        doc.Blocks.Add(new BlockUIContainer(element) { Margin = margin ?? new Thickness(0, 2, 0, 2) });
    }

    private static Image? LogoImage(string? data, double maxHeight)
    {
        var logo = ImageFromDataUrl(data);
        if (logo is null) return null;
        return new Image { Source = logo, Height = maxHeight, Stretch = Stretch.Uniform };
    }

    private static Image? BarcodeImage(string barcode, double maxWidth)
    {
        if (string.IsNullOrEmpty(barcode)) return null;
        var aspect = Code128.AspectRatio(barcode, 40);
        var width = Math.Min(maxWidth, 260);
        return new Image
        {
            Source = Code128.Image(barcode),
            Width = width,
            Height = Math.Min(44, width / Math.Max(1.5, aspect)),
            Stretch = Stretch.Fill,
            Margin = new Thickness(0, 2, 0, 0),
        };
    }

    private static Image? QrBlock(string payload, double size)
    {
        var qr = QrImage(payload);
        if (qr is null) return null;
        var img = new Image { Source = qr, Width = size, Height = size, Stretch = Stretch.Uniform, Margin = new Thickness(0, 4, 0, 2) };
        AutomationProperties.SetName(img, "receipt-qr");
        return img;
    }

    private static Border InvoiceBadge(ReceiptView v, double size)
    {
        var panel = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        var number = TextRun(v.InvoiceNo, size, true, null, true);
        panel.Children.Add(new TextBlock { Text = (v.LangAr ? "رقم الفاتورة" : "Invoice no.") + "  ", FontSize = size * 0.82, Foreground = LabelInk, VerticalAlignment = VerticalAlignment.Center });
        panel.Children.Add(new TextBlock { FontSize = size, FontWeight = FontWeights.Bold, Foreground = Brushes.Black, FlowDirection = FlowDirection.LeftToRight, VerticalAlignment = VerticalAlignment.Center, Text = number.Text });
        return new Border
        {
            BorderBrush = Brushes.Black,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(9, 3, 9, 3),
            Background = Brushes.White,
            Child = panel,
        };
    }

    // ---------- public receipt builders ----------

    /// <summary>Build the receipt FlowDocument with the receipt designer options.</summary>
    public static FlowDocument BuildReceipt(SaleDetailResponse detail, SettingsData settings, double pageWidth, bool duplicate = false)
    {
        var v = BuildView(detail, settings, duplicate);
        var receipt = settings.Receipt;
        var a4 = v.A4;
        var width = Math.Max(180, pageWidth);
        var pad = a4 ? 34 : Math.Max(8, width * 0.045);
        var usable = Math.Max(120, width - pad * 2);
        var baseSize = a4 ? 11.5 : (string.Equals(receipt.Width, "58", StringComparison.OrdinalIgnoreCase) ? 8.8 : 10.2);
        var doc = new FlowDocument
        {
            FontFamily = Font,
            FontSize = v.Scale(baseSize),
            PagePadding = new Thickness(pad),
            PageWidth = width,
            ColumnWidth = width,
            FlowDirection = v.LangAr ? FlowDirection.RightToLeft : FlowDirection.LeftToRight,
            Foreground = Brushes.Black,
        };
        return a4 ? BuildA4(doc, v, receipt, settings, usable) : BuildThermal(doc, v, receipt, settings, usable);
    }

    private static FlowDocument BuildThermal(FlowDocument doc, ReceiptView v, ReceiptData receipt, SettingsData settings, double usable)
    {
        var sp = v.Spacing;
        double S(double x) => v.Scale(x);

        // Logo, store name, tagline, contact and legal details.
        var logoPos = receipt.LogoPos is "start" or "end" ? receipt.LogoPos : "center";
        var logoAlign = logoPos == "start" ? v.StartAlign : logoPos == "end" ? v.EndAlign : TextAlignment.Center;
        if (receipt.ShowLogo)
        {
            var image = LogoImage(settings.Seller.Logo, 40);
            if (image is not null)
            {
                image.HorizontalAlignment = logoAlign == TextAlignment.Center ? HorizontalAlignment.Center : logoAlign == TextAlignment.Left ? HorizontalAlignment.Left : HorizontalAlignment.Right;
                AddBlock(doc, image, new Thickness(0, 0, 0, 3));
            }
        }
        doc.Blocks.Add(Para(TextRun(v.StoreName, S(15.5), true), v.HeaderAlign, S(15.5), sp, 1, 1));
        if (!string.IsNullOrWhiteSpace(v.HeaderText)) doc.Blocks.Add(Para(TextRun(v.HeaderText, S(9.2)), v.HeaderAlign, S(9.2), sp, 0, 1));
        if (receipt.ShowAddress && !string.IsNullOrWhiteSpace(v.Address)) doc.Blocks.Add(Para(TextRun(v.Address, S(8.8)), v.HeaderAlign, S(8.8), sp, 0, 1));
        if (receipt.ShowPhone && !string.IsNullOrWhiteSpace(v.Phone)) doc.Blocks.Add(Para(TextRun((v.LangAr ? "هاتف: " : "Tel: ") + v.Phone, S(8.8), ltr: false), v.HeaderAlign, S(8.8), sp, 0, 1));
        if (receipt.ShowEmail && !string.IsNullOrWhiteSpace(v.Email)) doc.Blocks.Add(Para(TextRun(v.Email, S(8.8), ltr: true), v.HeaderAlign, S(8.8), sp, 0, 1));
        if (receipt.ShowVatNo && !string.IsNullOrWhiteSpace(v.VatNo))
            doc.Blocks.Add(Para(TextRun((v.LangAr ? "الرقم الضريبي: " : "VAT No: ") + v.VatNo, S(8.2)), v.HeaderAlign, S(8.2), sp, 0, 1));
        if (receipt.ShowCrn && !string.IsNullOrWhiteSpace(v.Crn))
            doc.Blocks.Add(Para(TextRun((v.LangAr ? "السجل التجاري: " : "CRN: ") + v.Crn, S(8.2)), v.HeaderAlign, S(8.2), sp, 0, 1));

        // Document title, invoice number badge and optional barcode.
        AddRule(doc, usable, 4 * sp, 4 * sp);
        doc.Blocks.Add(Para(TextRun(v.Title, S(12), true), TextAlignment.Center, S(12), sp, 0, 2));
        AddBlock(doc, InvoiceBadge(v, S(9.5)), new Thickness(0, 1, 0, 2));
        if (!string.IsNullOrWhiteSpace(v.CopyLabel)) doc.Blocks.Add(Para(TextRun(v.CopyLabel, S(9), true), TextAlignment.Center, S(9), sp, 0, 1));
        if (!string.IsNullOrWhiteSpace(v.Barcode))
        {
            var bar = BarcodeImage(v.Barcode, usable - 8);
            if (bar is not null)
            {
                AddBlock(doc, bar, new Thickness(0, 2, 0, 0));
                doc.Blocks.Add(Para(TextRun(v.Barcode, S(8), false, null, true), TextAlignment.Center, S(8), sp, 0, 2));
            }
        }

        // Date, time, Hijri date and branch in a two-column grid.
        AddRule(doc, usable, 3 * sp, 3 * sp);
        var meta = new Table { CellSpacing = 0, Margin = new Thickness(0, 1 * sp, 0, 1 * sp) };
        meta.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
        meta.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
        var metaGroup = new TableRowGroup();
        var firstRow = new TableRow();
        firstRow.Cells.Add(MetaCell(v.LangAr ? "التاريخ" : "Date", v.DateText, S(8.2), S(9.6), v.StartAlign, true));
        firstRow.Cells.Add(MetaCell(v.LangAr ? "الوقت" : "Time", v.TimeText, S(8.2), S(9.6), v.StartAlign, true));
        metaGroup.Rows.Add(firstRow);
        if (receipt.ShowHijri && !string.IsNullOrWhiteSpace(v.Hijri))
            metaGroup.Rows.Add(MetaFullRow(v.LangAr ? "التاريخ الهجري" : "Hijri", v.Hijri, S(8.2), S(9.6)));
        if (receipt.ShowBranch && !string.IsNullOrWhiteSpace(v.BranchText))
            metaGroup.Rows.Add(MetaFullRow(v.LangAr ? "الفرع" : "Branch", v.BranchText, S(8.2), S(9.6)));
        meta.RowGroups.Add(metaGroup);
        doc.Blocks.Add(meta);
        AddRule(doc, usable, 3 * sp, 3 * sp);

        TableCell MetaCell(string label, string value, double small, double big, TextAlignment align, bool ltr)
        {
            var cell = new TableCell();
            cell.Padding = new Thickness(1, 1, 2, 1);
            cell.Blocks.Add(new Paragraph(TextRun(label, small, false, LabelInk)) { TextAlignment = align, Margin = new Thickness(0, 0, 0, 1), LineHeight = small * 1.25 });
            cell.Blocks.Add(new Paragraph(TextRun(value, big, true, null, ltr)) { TextAlignment = align, Margin = new Thickness(0), LineHeight = big * 1.25 });
            return cell;
        }
        TableRow MetaFullRow(string label, string value, double small, double big)
        {
            var row = new TableRow();
            var cell = new TableCell();
            cell.ColumnSpan = 2;
            cell.Padding = new Thickness(1, 2, 1, 1);
            cell.Blocks.Add(new Paragraph(TextRun(label, small, false, LabelInk)) { TextAlignment = v.StartAlign, Margin = new Thickness(0, 0, 0, 1), LineHeight = small * 1.25 });
            cell.Blocks.Add(new Paragraph(TextRun(value, big, true)) { TextAlignment = v.StartAlign, Margin = new Thickness(0), LineHeight = big * 1.25 });
            row.Cells.Add(cell);
            return row;
        }

        // Cashier, customer and invoice note.
        var party = new List<Inline>();
        void PartyLine(string label, string value, bool ltrValue = false)
        {
            if (string.IsNullOrWhiteSpace(value)) return;
            if (party.Count > 0) party.Add(TextRun("   ·   ", S(9), false, LabelInk));
            party.Add(TextRun(label + ": ", S(9), true));
            party.Add(TextRun(value, S(9), false, null, ltrValue));
        }
        if (receipt.ShowCashier) PartyLine(v.LangAr ? "الكاشير" : "Cashier", v.Cashier);
        if (receipt.ShowCustomer) PartyLine(v.LangAr ? "العميل" : "Customer", v.Customer);
        PartyLine(v.LangAr ? "ملاحظة" : "Note", v.Note);
        if (party.Count > 0)
        {
            var partyParagraph = new Paragraph { TextAlignment = v.HeaderAlign, Margin = new Thickness(0, 4 * sp, 0, 2 * sp), LineHeight = S(9) * 1.4 };
            foreach (var inline in party) partyParagraph.Inlines.Add(inline);
            doc.Blocks.Add(partyParagraph);
        }

        // Items table with a header row.
        var items = new Table { CellSpacing = 0, Margin = new Thickness(0, 4 * sp, 0, 2 * sp) };
        items.Columns.Add(new TableColumn { Width = new GridLength(2.05, GridUnitType.Star) });
        items.Columns.Add(new TableColumn { Width = new GridLength(0.5, GridUnitType.Star) });
        items.Columns.Add(new TableColumn { Width = new GridLength(0.95, GridUnitType.Star) });
        items.Columns.Add(new TableColumn { Width = new GridLength(1.0, GridUnitType.Star) });
        var itemGroup = new TableRowGroup();
        var head = new TableRow();
        if (v.Modern) head.Background = HeaderFill;
        var headThickness = v.Modern ? 1.4 : 0.8;
        head.Cells.Add(HeadCell(v.ItemHeaderProduct, v.StartAlign));
        head.Cells.Add(HeadCell(v.ItemHeaderQty, TextAlignment.Center));
        head.Cells.Add(HeadCell(v.ItemHeaderPrice, v.EndAlign));
        head.Cells.Add(HeadCell(v.ItemHeaderTotal, v.EndAlign));
        itemGroup.Rows.Add(head);
        foreach (var row in v.Items)
        {
            var tr = new TableRow();
            tr.Cells.Add(ItemCell(row.Name, v.StartAlign, false, false, false));
            tr.Cells.Add(ItemCell(row.Qty, TextAlignment.Center, true, false));
            tr.Cells.Add(ItemCell(row.Price, v.EndAlign, true, false));
            tr.Cells.Add(ItemCell(row.Total, v.EndAlign, true, true));
            itemGroup.Rows.Add(tr);
        }
        items.RowGroups.Add(itemGroup);
        doc.Blocks.Add(items);

        TableCell HeadCell(string text, TextAlignment align)
        {
            var p = new Paragraph(TextRun(text, S(8.3), true)) { TextAlignment = align, Margin = new Thickness(1, 2.5, 1, 2.5), LineHeight = S(8.3) * 1.25 };
            return new TableCell(p) { BorderBrush = Brushes.Black, BorderThickness = new Thickness(0, headThickness, 0, headThickness), Padding = new Thickness(0, 1, 0, 1) };
        }
        TableCell ItemCell(string text, TextAlignment align, bool bold, bool strong, bool ltr = true)
        {
            var p = new Paragraph(TextRun(text, S(9.6), bold || strong, null, ltr)) { TextAlignment = align, Margin = new Thickness(1, 3 * sp, 1, 3 * sp), LineHeight = S(9.6) * 1.3 };
            return new TableCell(p) { Padding = new Thickness(0) };
        }

        // Totals table.
        AddRule(doc, usable, 3 * sp, 3 * sp);
        var totals = new Table { CellSpacing = 0, Margin = new Thickness(0, 1 * sp, 0, 2 * sp) };
        totals.Columns.Add(new TableColumn { Width = new GridLength(1.3, GridUnitType.Star) });
        totals.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
        var totalsGroup = new TableRowGroup();
        foreach (var row in v.Totals)
        {
            var tr = new TableRow();
            var big = row.Bold ? S(11.5) : S(9.8);
            var topBorder = row.Bold ? new Thickness(0, v.Modern ? 1.8 : 0.9, 0, 0) : new Thickness(0);
            var padTop = row.Bold ? 4 * sp : 2 * sp;
            var label = new Paragraph(TextRun(row.Label, big, row.Bold)) { TextAlignment = v.StartAlign, Margin = new Thickness(1, padTop, 1, 2 * sp), LineHeight = big * 1.3 };
            var value = new Paragraph(TextRun(row.Value, big, row.Bold || row.Bold, null, true)) { TextAlignment = v.EndAlign, Margin = new Thickness(1, padTop, 1, 2 * sp), LineHeight = big * 1.3 };
            tr.Cells.Add(new TableCell(label) { BorderBrush = Brushes.Black, BorderThickness = topBorder });
            tr.Cells.Add(new TableCell(value) { BorderBrush = Brushes.Black, BorderThickness = topBorder });
            totalsGroup.Rows.Add(tr);
        }
        totals.RowGroups.Add(totalsGroup);
        doc.Blocks.Add(totals);

        // Payment block.
        var payRows = new List<(string Label, string Value, bool Bold)>();
        if (receipt.ShowPayment && v.PaymentMethod != "credit")
        {
            payRows.Add((v.LangAr ? "طريقة الدفع" : "Payment", v.Payment, false));
            if (v.ShowPaid) payRows.Add((v.LangAr ? "المدفوع" : "Paid", Loc.Money(v.Paid), false));
            if (v.ChangeDue > 0) payRows.Add((v.LangAr ? "الباقي" : "Change", Loc.Money(v.ChangeDue), false));
        }
        if (v.PaymentMethod == "credit") payRows.Add((v.LangAr ? "آجل" : "Credit", v.Totals.Count > 0 ? v.Totals[^1].Value : "", true));
        if (payRows.Count > 0)
        {
            AddRule(doc, usable, 2 * sp, 3 * sp);
            var pay = new Table { CellSpacing = 0, Margin = new Thickness(0, 0, 0, 2 * sp) };
            pay.Columns.Add(new TableColumn { Width = new GridLength(1.2, GridUnitType.Star) });
            pay.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
            var pg = new TableRowGroup();
            foreach (var row in payRows)
            {
                var tr = new TableRow();
                tr.Cells.Add(new TableCell(new Paragraph(TextRun(row.Label, S(9.2), false, LabelInk)) { TextAlignment = v.StartAlign, Margin = new Thickness(1, 2 * sp, 1, 2 * sp), LineHeight = S(9.2) * 1.3 }));
                tr.Cells.Add(new TableCell(new Paragraph(TextRun(row.Value, S(9.4), true, null, true)) { TextAlignment = v.EndAlign, Margin = new Thickness(1, 2 * sp, 1, 2 * sp), LineHeight = S(9.4) * 1.3 }));
                pg.Rows.Add(tr);
            }
            pay.RowGroups.Add(pg);
            doc.Blocks.Add(pay);
        }

        // ZATCA QR code (always printed when present).
        var qr = QrBlock(v.Qr, usable < 240 ? 96 : 112);
        if (qr is not null) AddBlock(doc, qr, new Thickness(0, 4, 0, 2));

        if (v.Voided) doc.Blocks.Add(Para(TextRun(v.LangAr ? "✕ فاتورة ملغاة ✕" : "✕ VOIDED INVOICE ✕", S(11.5), true, VoidRed), TextAlignment.Center, S(11.5), sp, 2, 2));
        if (!string.IsNullOrWhiteSpace(v.ThankYou)) doc.Blocks.Add(Para(TextRun(v.ThankYou, S(9.6), true), TextAlignment.Center, S(9.6), sp, 3, 1));
        if (!string.IsNullOrWhiteSpace(v.Footer)) doc.Blocks.Add(Para(TextRun(v.Footer, S(8.6), false, LabelInk), TextAlignment.Center, S(8.6), sp, 0, 1));
        return doc;
    }

    private static FlowDocument BuildA4(FlowDocument doc, ReceiptView v, ReceiptData receipt, SettingsData settings, double usable)
    {
        double S(double x) => v.Scale(x);
        var sp = v.Spacing;

        // Header: brand column and document column.
        var head = new Table { CellSpacing = 0, Margin = new Thickness(0, 0, 0, 8) };
        head.Columns.Add(new TableColumn { Width = new GridLength(1.2, GridUnitType.Star) });
        head.Columns.Add(new TableColumn { Width = new GridLength(0.9, GridUnitType.Star) });
        var hg = new TableRowGroup();
        var hrow = new TableRow();
        var brand = new TableCell { BorderBrush = Brushes.Black, BorderThickness = new Thickness(0, 0, 0, 1.2), Padding = new Thickness(0, 0, 12, 10) };
        if (receipt.ShowLogo)
        {
            var logo = LogoImage(settings.Seller.Logo, 56);
            if (logo is not null)
            {
                logo.HorizontalAlignment = HorizontalAlignment.Left;
                logo.Margin = new Thickness(0, 0, 0, 4);
                brand.Blocks.Add(new BlockUIContainer(logo) { FlowDirection = FlowDirection.LeftToRight });
            }
        }
        brand.Blocks.Add(new Paragraph(TextRun(v.StoreName, S(19), true)) { TextAlignment = v.StartAlign, Margin = new Thickness(0, 0, 0, 2), LineHeight = S(19) * 1.25 });
        if (!string.IsNullOrWhiteSpace(v.HeaderText)) brand.Blocks.Add(new Paragraph(TextRun(v.HeaderText, S(10), false, LabelInk)) { TextAlignment = v.StartAlign, Margin = new Thickness(0, 0, 0, 3) });
        if (receipt.ShowAddress && !string.IsNullOrWhiteSpace(v.Address)) brand.Blocks.Add(new Paragraph(TextRun(v.Address, S(9.6))) { TextAlignment = v.StartAlign, Margin = new Thickness(0, 0, 0, 1) });
        if (receipt.ShowPhone && !string.IsNullOrWhiteSpace(v.Phone)) brand.Blocks.Add(new Paragraph(TextRun((v.LangAr ? "هاتف: " : "Tel: ") + v.Phone, S(9.6))) { TextAlignment = v.StartAlign, Margin = new Thickness(0, 0, 0, 1) });
        if (receipt.ShowEmail && !string.IsNullOrWhiteSpace(v.Email)) brand.Blocks.Add(new Paragraph(TextRun(v.Email, S(9.6), ltr: true)) { TextAlignment = v.StartAlign, Margin = new Thickness(0, 0, 0, 1) });
        if (receipt.ShowVatNo && !string.IsNullOrWhiteSpace(v.VatNo)) brand.Blocks.Add(new Paragraph(TextRun((v.LangAr ? "الرقم الضريبي: " : "VAT No: ") + v.VatNo, S(9), false, LabelInk)) { TextAlignment = v.StartAlign, Margin = new Thickness(0, 2, 0, 0) });
        if (receipt.ShowCrn && !string.IsNullOrWhiteSpace(v.Crn)) brand.Blocks.Add(new Paragraph(TextRun((v.LangAr ? "السجل التجاري: " : "CRN: ") + v.Crn, S(9), false, LabelInk)) { TextAlignment = v.StartAlign, Margin = new Thickness(0) });
        hrow.Cells.Add(brand);

        var docCell = new TableCell { BorderBrush = Brushes.Black, BorderThickness = new Thickness(0, 0, 0, 1.2), Padding = new Thickness(12, 0, 0, 10) };
        docCell.Blocks.Add(new Paragraph(TextRun(v.Title, S(18), true)) { TextAlignment = v.EndAlign, Margin = new Thickness(0, 0, 0, 4), LineHeight = S(18) * 1.25 });
        var invLine = new Paragraph { TextAlignment = v.EndAlign, Margin = new Thickness(0, 0, 0, 4) };
        invLine.Inlines.Add(TextRun((v.LangAr ? "رقم الفاتورة: " : "Invoice no.: ") + v.InvoiceNo, S(11), true, null, true));
        docCell.Blocks.Add(invLine);
        if (!string.IsNullOrWhiteSpace(v.CopyLabel)) docCell.Blocks.Add(new Paragraph(TextRun(v.CopyLabel, S(10), true)) { TextAlignment = v.EndAlign, Margin = new Thickness(0, 0, 0, 4) });
        if (!string.IsNullOrWhiteSpace(v.Barcode))
        {
            var bar = BarcodeImage(v.Barcode, 210);
            if (bar is not null)
            {
                bar.HorizontalAlignment = v.EndAlign == TextAlignment.Right ? HorizontalAlignment.Right : HorizontalAlignment.Left;
                docCell.Blocks.Add(new BlockUIContainer(bar) { Margin = new Thickness(0, 2, 0, 0) });
                docCell.Blocks.Add(new Paragraph(TextRun(v.Barcode, S(8.5), false, null, true)) { TextAlignment = v.EndAlign, Margin = new Thickness(0) });
            }
        }
        docCell.Blocks.Add(new Paragraph(TextRun((v.LangAr ? "التاريخ: " : "Date: ") + v.DateText + "    " + (v.LangAr ? "الوقت: " : "Time: ") + v.TimeText, S(10), false, null, true)) { TextAlignment = v.EndAlign, Margin = new Thickness(0, 3, 0, 0) });
        if (receipt.ShowHijri && !string.IsNullOrWhiteSpace(v.Hijri)) docCell.Blocks.Add(new Paragraph(TextRun((v.LangAr ? "التاريخ الهجري: " : "Hijri: ") + v.Hijri, S(9.5))) { TextAlignment = v.EndAlign, Margin = new Thickness(0) });
        hrow.Cells.Add(docCell);
        hg.Rows.Add(hrow);
        head.RowGroups.Add(hg);
        doc.Blocks.Add(head);

        // Parties: branch, cashier, customer and note.
        var parties = new List<(string Label, string Value)>();
        if (receipt.ShowBranch && !string.IsNullOrWhiteSpace(v.BranchText)) parties.Add((v.LangAr ? "الفرع" : "Branch", v.BranchText));
        if (receipt.ShowCashier && !string.IsNullOrWhiteSpace(v.Cashier)) parties.Add((v.LangAr ? "الكاشير" : "Cashier", v.Cashier));
        if (receipt.ShowCustomer && !string.IsNullOrWhiteSpace(v.Customer)) parties.Add((v.LangAr ? "العميل" : "Customer", v.Customer));
        if (!string.IsNullOrWhiteSpace(v.Note)) parties.Add((v.LangAr ? "ملاحظات" : "Notes", v.Note));
        if (parties.Count > 0)
        {
            var grid = new Table { CellSpacing = 0, Margin = new Thickness(0, 8, 0, 8) };
            grid.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
            grid.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
            var pg = new TableRowGroup();
            for (var i = 0; i < parties.Count; i += 2)
            {
                var tr = new TableRow();
                tr.Cells.Add(PartyCell(parties[i].Label, parties[i].Value));
                var second = i + 1 < parties.Count ? PartyCell(parties[i + 1].Label, parties[i + 1].Value) : new TableCell();
                tr.Cells.Add(second);
                pg.Rows.Add(tr);
            }
            grid.RowGroups.Add(pg);
            doc.Blocks.Add(grid);
            TableCell PartyCell(string label, string value)
            {
                var cell = new TableCell { Padding = new Thickness(0, 3, 8, 5), BorderBrush = SoftLine, BorderThickness = new Thickness(0, 0, 0, 0.5) };
                cell.Blocks.Add(new Paragraph(TextRun(label, S(8.8), false, LabelInk)) { TextAlignment = v.StartAlign, Margin = new Thickness(0, 0, 0, 1) });
                cell.Blocks.Add(new Paragraph(TextRun(value, S(11), true)) { TextAlignment = v.StartAlign, Margin = new Thickness(0) });
                return cell;
            }
        }

        // Items table with row number column.
        var items = new Table { CellSpacing = 0, Margin = new Thickness(0, 6, 0, 10) };
        items.Columns.Add(new TableColumn { Width = new GridLength(26) });
        items.Columns.Add(new TableColumn { Width = new GridLength(2.1, GridUnitType.Star) });
        items.Columns.Add(new TableColumn { Width = new GridLength(50) });
        items.Columns.Add(new TableColumn { Width = new GridLength(88) });
        items.Columns.Add(new TableColumn { Width = new GridLength(96) });
        var ig = new TableRowGroup();
        var ih = new TableRow { Background = HeaderFill };
        ih.Cells.Add(A4Head("#", TextAlignment.Center));
        ih.Cells.Add(A4Head(v.ItemHeaderProduct, v.StartAlign));
        ih.Cells.Add(A4Head(v.ItemHeaderQty, TextAlignment.Center));
        ih.Cells.Add(A4Head(v.ItemHeaderPrice, v.EndAlign));
        ih.Cells.Add(A4Head(v.ItemHeaderTotal, v.EndAlign));
        ig.Rows.Add(ih);
        for (var i = 0; i < v.Items.Count; i++)
        {
            var row = v.Items[i];
            var tr = new TableRow();
            tr.Cells.Add(A4Body((i + 1).ToString(), TextAlignment.Center, false, false));
            tr.Cells.Add(A4Body(row.Name, v.StartAlign, false, false));
            tr.Cells.Add(A4Body(row.Qty, TextAlignment.Center, true, false));
            tr.Cells.Add(A4Body(row.Price, v.EndAlign, true, false));
            tr.Cells.Add(A4Body(row.Total, v.EndAlign, true, true));
            ig.Rows.Add(tr);
        }
        items.RowGroups.Add(ig);
        doc.Blocks.Add(items);
        TableCell A4Head(string text, TextAlignment align)
        {
            var p = new Paragraph(TextRun(text, S(9.6), true)) { TextAlignment = align, Margin = new Thickness(4, 5, 4, 5) };
            return new TableCell(p) { BorderBrush = Brushes.Black, BorderThickness = new Thickness(0, 1, 0, 1), Padding = new Thickness(0) };
        }
        TableCell A4Body(string text, TextAlignment align, bool ltr, bool bold)
        {
            var p = new Paragraph(TextRun(text, S(10.6), bold, null, ltr)) { TextAlignment = align, Margin = new Thickness(4, 5, 4, 5), LineHeight = S(10.6) * 1.28 };
            return new TableCell(p) { BorderBrush = SoftLine, BorderThickness = new Thickness(0, 0, 0, 0.5), Padding = new Thickness(0) };
        }

        // Bottom: payment and QR on one side, totals on the other.
        var bottom = new Table { CellSpacing = 0, Margin = new Thickness(0, 2, 0, 6) };
        bottom.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
        bottom.Columns.Add(new TableColumn { Width = new GridLength(250) });
        var bg = new TableRowGroup();
        var brow = new TableRow();
        var left = new TableCell { Padding = new Thickness(0, 0, 14, 0) };
        if (receipt.ShowPayment && v.PaymentMethod != "credit")
        {
            left.Blocks.Add(new Paragraph(TextRun((v.LangAr ? "طريقة الدفع" : "Payment") + ": " + v.Payment, S(10))) { TextAlignment = v.StartAlign, Margin = new Thickness(0, 2, 0, 2) });
            if (v.ShowPaid) left.Blocks.Add(new Paragraph(TextRun((v.LangAr ? "المدفوع" : "Paid") + ": " + Loc.Money(v.Paid), S(10))) { TextAlignment = v.StartAlign, Margin = new Thickness(0, 2, 0, 2) });
            if (v.ChangeDue > 0) left.Blocks.Add(new Paragraph(TextRun((v.LangAr ? "الباقي" : "Change") + ": " + Loc.Money(v.ChangeDue), S(10))) { TextAlignment = v.StartAlign, Margin = new Thickness(0, 2, 0, 2) });
        }
        if (v.PaymentMethod == "credit")
            left.Blocks.Add(new Paragraph(TextRun((v.LangAr ? "آجل" : "Credit") + ": " + v.Totals[^1].Value, S(10), true)) { TextAlignment = v.StartAlign, Margin = new Thickness(0, 2, 0, 2) });
        var qr = QrBlock(v.Qr, 120);
        if (qr is not null)
        {
            qr.HorizontalAlignment = HorizontalAlignment.Left;
            left.Blocks.Add(new BlockUIContainer(qr) { Margin = new Thickness(0, 8, 0, 0), FlowDirection = FlowDirection.LeftToRight });
        }
        brow.Cells.Add(left);

        var right = new TableCell { Padding = new Thickness(0) };
        var totals = new Table { CellSpacing = 0, Margin = new Thickness(0) };
        totals.Columns.Add(new TableColumn { Width = new GridLength(1.4, GridUnitType.Star) });
        totals.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
        var tg = new TableRowGroup();
        foreach (var row in v.Totals)
        {
            var tr = new TableRow();
            var big = row.Bold ? S(13) : S(10.5);
            var border = row.Bold ? new Thickness(0, 1.5, 0, 0) : new Thickness(0, 0, 0, 0.5);
            var top = row.Bold ? 6 : 3;
            tr.Cells.Add(new TableCell(new Paragraph(TextRun(row.Label, big, row.Bold)) { TextAlignment = v.StartAlign, Margin = new Thickness(4, top, 4, 4) }) { BorderBrush = row.Bold ? Brushes.Black : SoftLine, BorderThickness = border });
            tr.Cells.Add(new TableCell(new Paragraph(TextRun(row.Value, big, row.Bold || row.Bold, null, true)) { TextAlignment = v.EndAlign, Margin = new Thickness(4, top, 4, 4) }) { BorderBrush = row.Bold ? Brushes.Black : SoftLine, BorderThickness = border });
            tg.Rows.Add(tr);
        }
        totals.RowGroups.Add(tg);
        right.Blocks.Add(totals);
        brow.Cells.Add(right);
        bg.Rows.Add(brow);
        bottom.RowGroups.Add(bg);
        doc.Blocks.Add(bottom);

        if (v.Voided) doc.Blocks.Add(new Paragraph(TextRun(v.LangAr ? "✕ فاتورة ملغاة ✕" : "✕ VOIDED INVOICE ✕", S(13), true, VoidRed)) { TextAlignment = v.EndAlign, Margin = new Thickness(0, 6, 0, 4) });
        var tail = new Paragraph { TextAlignment = v.EndAlign, Margin = new Thickness(0, 10, 0, 0), BorderBrush = Brushes.Black, BorderThickness = new Thickness(0, 1, 0, 0), Padding = new Thickness(0, 8, 0, 0) };
        if (!string.IsNullOrWhiteSpace(v.ThankYou)) tail.Inlines.Add(TextRun(v.ThankYou, S(10.5), true));
        if (!string.IsNullOrWhiteSpace(v.Footer)) { if (tail.Inlines.Count > 0) tail.Inlines.Add(new LineBreak()); tail.Inlines.Add(TextRun(v.Footer, S(9.5), false, LabelInk)); }
        if (tail.Inlines.Count > 0) doc.Blocks.Add(tail);
        return doc;
    }

    /// <summary>Build a receipt FlowDocument for the given settings (width applies to 80/58mm thermal printers).</summary>
    public static FlowDocument BuildReceiptFor(SaleDetailResponse detail, SettingsData settings, bool duplicate = false)
    {
        var widthSetting = settings.Receipt.Width;
        var a4 = string.Equals(widthSetting, "a4", StringComparison.OrdinalIgnoreCase);
        var width = a4 ? A4Width : MmToDip(widthSetting == "58" ? 58 : 80);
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

    private static string SampleQr()
    {
        static string Tlv(byte tag, string text)
        {
            var bytes = Encoding.UTF8.GetBytes(text);
            return $"{(char)tag}{(char)bytes.Length}{text}";
        }
        var payload = Tlv(1, "SnS POS") + Tlv(2, "300000000000003") + Tlv(3, "2026-12-25T12:00:00Z") + Tlv(4, "110.00") + Tlv(5, "11.00");
        return Convert.ToBase64String(Encoding.UTF8.GetBytes(payload));
    }

    public static SaleDetailResponse SampleDetail(string cashier, string number = "SNS-000123")
    {
        var now = DateTimeOffset.Now;
        return new SaleDetailResponse
        {
            Sale = new Sale
            {
                Id = 0, Number = number, Ts = now.ToUnixTimeMilliseconds(), Gross = 11500, Discount = 500,
                Net = 9565, Vat = 1435, Total = 11000, Payment = "cash", Paid = 12000, ChangeDue = 1000,
                Cashier = cashier, Status = "completed", Kind = "sale",
                Hijri = "15/07/1448", Qr = SampleQr(), Note = "",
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
        return PreviewOrPrint(owner, title, () => BuildReport(title, from, to, report, settings, A4Width, A4Height));
    }

    /// <summary>Show the print preview first when the report preview setting is ON.
    /// The preview shows the same FlowDocument that Print sends to the printer.</summary>
    private static bool PreviewOrPrint(Window? owner, string title, Func<FlowDocument> build, string? printerName = null, bool fitHeightToPage = false)
    {
        if (UiPrefs.Current.ShowReportPreview && !App.SelfTest)
        {
            var preview = new Views.DocumentPreviewWindow(owner, title, build(), () => Print(build(), title, printerName, fitHeightToPage));
            return preview.ShowDialog() == true;
        }
        return Print(build(), title, printerName, fitHeightToPage);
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
        var head = new TableRow { Background = HeaderFill, FontWeight = FontWeights.SemiBold };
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
        { BorderBrush = SoftLine, BorderThickness = new Thickness(0.4) };
    }

    public static bool PrintTable(Window owner, string title, string subtitle, IReadOnlyList<string> headers, IReadOnlyList<string[]> rows, SettingsData settings, string? printerName = null)
    {
        return PreviewOrPrint(owner, title, () => BuildTable(title, subtitle, headers, rows, settings, A4Width, A4Height), printerName);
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
