using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;

namespace SnSPos.Native.Services;

/// <summary>Barcode label content and printing (label roll or A4 sheet) using native WPF controls.</summary>
public static class LabelPrinter
{
    public static readonly Dictionary<string, (double W, double H)> Sizes = new()
    {
        ["50x30"] = (50, 30), ["40x30"] = (40, 30), ["38x25"] = (38, 25), ["58x40"] = (58, 40), ["70x40"] = (70, 40),
    };

    public static string NameOf(Product p, LabelPrefs cfg)
    {
        if (cfg.Both) return string.IsNullOrWhiteSpace(p.NameEn) ? p.NameAr : $"{p.NameAr} / {p.NameEn}";
        return Loc.IsArabic ? (string.IsNullOrWhiteSpace(p.NameAr) ? p.NameEn : p.NameAr) : (string.IsNullOrWhiteSpace(p.NameEn) ? p.NameAr : p.NameEn);
    }

    /// <summary>One label as a native WPF element at its real physical size in device-independent pixels.</summary>
    public static FrameworkElement BuildLabel(Product p, LabelPrefs cfg, SettingsData settings, double widthDip, double heightDip, bool border)
    {
        var root = new Border
        {
            Width = widthDip,
            Height = heightDip,
            Background = Brushes.White,
            BorderBrush = border ? Brushes.LightGray : Brushes.Transparent,
            BorderThickness = new Thickness(border ? 0.8 : 0),
            Padding = new Thickness(widthDip * 0.035, heightDip * 0.04, widthDip * 0.035, heightDip * 0.04),
            SnapsToDevicePixels = true,
        };
        var grid = new Grid();
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        var font = new FontFamily("Segoe UI, Noto Naskh Arabic, Arial");

        var row = 0;
        if (cfg.Store)
        {
            grid.Children.Add(Add(new TextBlock
            {
                Text = settings.Seller.Name,
                FontFamily = font,
                FontSize = Math.Max(5.5, heightDip * 0.065),
                Foreground = Brushes.DimGray,
                TextAlignment = TextAlignment.Center,
                TextTrimming = TextTrimming.CharacterEllipsis,
            }, 0));
            row = 1;
        }
        if (cfg.Name)
        {
            grid.Children.Add(Add(new TextBlock
            {
                Text = NameOf(p, cfg),
                FontFamily = font,
                FontSize = Math.Max(6.5, heightDip * 0.09),
                FontWeight = FontWeights.Bold,
                Foreground = Brushes.Black,
                TextAlignment = TextAlignment.Center,
                TextWrapping = TextWrapping.Wrap,
                MaxHeight = heightDip * 0.26,
                TextTrimming = TextTrimming.CharacterEllipsis,
            }, row));
        }
        row = 2;
        var bars = cfg.Barcode && !string.IsNullOrWhiteSpace(p.Barcode) && PrintService.BarcodeText(p.Barcode).Length > 0;
        if (bars)
        {
            var text = PrintService.BarcodeText(p.Barcode);
            grid.Children.Add(Add(new Image
            {
                Source = Code128.Image(text),
                Stretch = Stretch.Fill,
                Margin = new Thickness(0, heightDip * 0.02, 0, 0),
                HorizontalAlignment = HorizontalAlignment.Stretch,
                VerticalAlignment = VerticalAlignment.Stretch,
            }, 2));
            row = 3;
            grid.Children.Add(Add(new TextBlock
            {
                Text = text,
                FontFamily = font,
                FontSize = Math.Max(5.5, heightDip * 0.062),
                Foreground = Brushes.Black,
                TextAlignment = TextAlignment.Center,
                FlowDirection = FlowDirection.LeftToRight,
            }, 3));
            row = 4;
        }
        if (cfg.Price)
        {
            var priceRow = bars ? 4 : row;
            var currency = string.IsNullOrWhiteSpace(settings.Store.Currency) ? "SAR" : settings.Store.Currency;
            var price = new TextBlock
            {
                FontFamily = font,
                TextAlignment = TextAlignment.Center,
                Foreground = Brushes.Black,
                Margin = new Thickness(0, heightDip * 0.02, 0, 0),
                FlowDirection = FlowDirection.LeftToRight,
            };
            price.Inlines.Add(new System.Windows.Documents.Run(Loc.Money(p.Price)) { FontSize = Math.Max(8, heightDip * 0.13), FontWeight = FontWeights.Bold });
            price.Inlines.Add(new System.Windows.Documents.Run(" " + currency) { FontSize = Math.Max(5.5, heightDip * 0.065), FontWeight = FontWeights.SemiBold });
            if (!bars) grid.RowDefinitions[priceRow].Height = new GridLength(1, GridUnitType.Star);
            grid.Children.Add(Add(price, priceRow));
        }
        root.Child = grid;
        return root;

        UIElement Add(UIElement el, int r) { Grid.SetRow(el, r); return el; }
    }

    public static FlowDocument BuildDocument(IEnumerable<(Product Product, LabelPrefs Config, int Copies)> items, LabelPrefs cfg, SettingsData settings)
    {
        var all = new List<Product>();
        foreach (var (product, config, copies) in items)
            for (var i = 0; i < Math.Max(1, copies); i++) all.Add(product);
        var (wMm, hMm) = Sizes.TryGetValue(cfg.Size, out var size) ? size : Sizes["50x30"];
        var wDip = PrintService.MmToDip(wMm);
        var hDip = PrintService.MmToDip(hMm);
        var sheet = cfg.Layout == "sheet";
        var doc = new FlowDocument
        {
            PagePadding = new Thickness(0),
            FlowDirection = FlowDirection.LeftToRight,
            FontFamily = new FontFamily("Segoe UI, Noto Naskh Arabic, Arial"),
        };
        if (!sheet)
        {
            doc.PageWidth = wDip;
            doc.PageHeight = hDip;
            doc.ColumnWidth = wDip;
            foreach (var p in all)
            {
                var label = BuildLabel(p, cfg, settings, wDip - 1, hDip - 1, border: false);
                label.Margin = new Thickness(0.5);
                doc.Blocks.Add(new BlockUIContainer(label) { Margin = new Thickness(0) });
            }
            return doc;
        }
        doc.PageWidth = PrintService.A4Width;
        doc.PageHeight = PrintService.A4Height;
        doc.ColumnWidth = PrintService.A4Width;
        doc.PagePadding = new Thickness(24);
        var contentW = PrintService.A4Width - 48;
        var contentH = PrintService.A4Height - 48;
        const double gap = 5;
        var cols = Math.Max(1, (int)Math.Floor((contentW + gap) / (wDip + gap)));
        var rows = Math.Max(1, (int)Math.Floor((contentH + gap) / (hDip + gap)));
        var perPage = cols * rows;
        for (var start = 0; start < all.Count; start += perPage)
        {
            var wrap = new WrapPanel
            {
                Orientation = Orientation.Horizontal,
                Width = contentW,
                Height = contentH,
                HorizontalAlignment = HorizontalAlignment.Left,
                VerticalAlignment = VerticalAlignment.Top,
            };
            foreach (var p in all.Skip(start).Take(perPage))
            {
                var label = BuildLabel(p, cfg, settings, wDip, hDip, border: true);
                label.Margin = new Thickness(gap / 2);
                wrap.Children.Add(label);
            }
            doc.Blocks.Add(new BlockUIContainer(wrap) { Margin = new Thickness(0) });
        }
        return doc;
    }

    public static bool Print(IReadOnlyList<Product> products, LabelPrefs cfg, SettingsData settings, out string error)
    {
        error = "";
        if (products.Count == 0) { error = Loc.T("اختر صنفاً واحداً على الأقل.", "Select at least one item."); return false; }
        var doc = BuildDocument(products.Select((p) => (p, cfg, Math.Clamp(cfg.Copies, 1, 500))), cfg, settings);
        var printer = !string.IsNullOrWhiteSpace(cfg.Printer) ? cfg.Printer : UiPrefs.Current.WindowsPrinter;
        if (PrintService.TryPrint(doc, Loc.T("ملصقات", "Labels"), out var printError, string.IsNullOrWhiteSpace(printer) ? null : printer)) return true;
        error = string.IsNullOrWhiteSpace(printError) ? Loc.T("تعذرت الطباعة. راجع الطابعة في إعدادات Windows.", "The print did not start. Check the printer in Windows settings.") : printError;
        return false;
    }
}
