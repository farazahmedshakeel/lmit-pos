using System.Globalization;

namespace SnSPos.Native.Services;

// Product import parser. Accepts CSV and TSV files from Excel, Google Sheets,
// SnS exports and other catalogue exports. Same rules as public/js/import.js.
public static class ProductCsv
{
    private static readonly (string Key, string[] Names)[] Aliases =
    {
        ("name", new[] { "product", "name", "product_name", "item_name", "item", "name_ar", "arabic_name", "الاسم_بالعربية", "الاسم", "اسم_المنتج", "المنتج", "الصنف" }),
        ("nameEn", new[] { "name_en", "english_name", "english", "englishname", "الاسم_بالإنجليزية" }),
        ("sku", new[] { "sku", "code", "item_code", "product_code", "sku_code" }),
        ("barcode", new[] { "barcode", "bar_code", "ean", "ean13", "upc", "الباركود" }),
        ("category", new[] { "productgroup", "product_group", "group", "category", "department", "القسم", "المجموعة" }),
        ("unit", new[] { "measurement", "unit", "uom", "measure", "الوحدة" }),
        ("price", new[] { "price", "sale_price", "selling_price", "unit_price", "retail_price", "السعر", "سعر_البيع" }),
        ("cost", new[] { "cost", "cost_price", "purchase_price", "buy_price", "سعر_التكلفة" }),
        ("tax", new[] { "tax", "vat", "vat_pct", "tax_rate", "vat_rate", "tax_percent", "ضريبة" }),
        ("taxInclusive", new[] { "istaxinclusive", "is_tax_inclusive", "taxinclusive", "tax_inclusive" }),
        ("service", new[] { "isservice", "is_service", "service" }),
        ("active", new[] { "isenabled", "is_enabled", "active", "enabled", "فعال" }),
        ("stock", new[] { "quantity", "stock", "qty", "stock_qty", "on_hand", "onhand", "المخزون", "الكمية" }),
        ("low", new[] { "reorderpoint", "reorder_point", "reorder", "low_stock", "low", "min_stock", "reorder_level", "alert_qty", "حد_التنبيه" }),
        ("expiry", new[] { "expiry", "expiry_date", "expiration", "expire_date", "تاريخ_الانتهاء" }),
        ("stop", new[] { "stop_sale", "disabled", "stopped", "إيقاف_البيع" }),
        ("note", new[] { "note", "notes", "ملاحظة" }),
        ("description", new[] { "description", "desc", "details" }),
        ("discount", new[] { "discount", "discount_pct", "discount_percent", "خصم" }),
    };

    public static char DetectDelimiter(string text)
    {
        var line = text.Split('\n').Select((r) => r.TrimEnd('\r')).FirstOrDefault((row) => row.Trim().Length > 0) ?? "";
        var counts = new Dictionary<char, int> { ['\t'] = 0, [','] = 0, [';'] = 0 };
        var quoted = false;
        foreach (var ch in line)
        {
            if (ch == '"') quoted = !quoted;
            else if (!quoted && counts.ContainsKey(ch)) counts[ch]++;
        }
        var best = ',';
        foreach (var d in new[] { '\t', ';', ',' })
            if (counts[d] > counts[best]) best = d;
        return best;
    }

    public static List<List<string>> ParseCsv(string text, char? delimiter = null)
    {
        var d = delimiter ?? DetectDelimiter(text);
        var rows = new List<List<string>>();
        var row = new List<string>();
        var cell = new System.Text.StringBuilder();
        var quoted = false;
        for (var i = 0; i < text.Length; i++)
        {
            var ch = text[i];
            if (quoted)
            {
                if (ch == '"')
                {
                    if (i + 1 < text.Length && text[i + 1] == '"') { cell.Append('"'); i++; }
                    else quoted = false;
                }
                else cell.Append(ch);
            }
            else if (ch == '"') quoted = true;
            else if (ch == d) { row.Add(cell.ToString()); cell.Clear(); }
            else if (ch == '\n') { row.Add(cell.ToString()); rows.Add(row); row = new List<string>(); cell.Clear(); }
            else if (ch != '\r') cell.Append(ch);
        }
        if (cell.Length > 0 || row.Count > 0) { row.Add(cell.ToString()); rows.Add(row); }
        return rows.Where((r) => r.Any((c) => c.Trim().Length > 0)).ToList();
    }

    private static string NormalizeHeader(string h)
    {
        var s = h.TrimStart('\uFEFF').Trim().ToLowerInvariant();
        var sb = new System.Text.StringBuilder();
        foreach (var ch in s)
        {
            if (char.IsWhiteSpace(ch) || ch is '-' or '.' or '/') sb.Append('_');
            else if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_' || (ch >= '\u0600' && ch <= '\u06FF')) sb.Append(ch);
        }
        return sb.ToString();
    }

    private static double Num(string? v)
    {
        var s = (v ?? "").Trim().Replace(",", "").Replace(" ", "").Replace("\u00A0", "");
        if (s.Length == 0) return 0;
        return double.TryParse(s, NumberStyles.Number, CultureInfo.InvariantCulture, out var n) && double.IsFinite(n) ? n : 0;
    }

    private static long Halalas(string? v) => (long)Math.Round(Num(v) * 100, MidpointRounding.AwayFromZero);
    private static bool Flag(string? v) => new[] { "1", "true", "yes", "y", "نعم" }.Contains((v ?? "").Trim().ToLowerInvariant());
    private static double Clamp(double n, double lo, double hi) => Math.Max(lo, Math.Min(hi, n));
    private static string Cut(string? s, int max) { var v = (s ?? "").Trim(); return v.Length > max ? v[..max] : v; }

    public sealed class ParseResult
    {
        public List<Dictionary<string, object?>> Products { get; } = new();
        public int Skipped { get; set; }
        public bool NoNameColumn { get; set; }
    }

    public static ParseResult Parse(string text, bool vatIncluded)
    {
        var result = new ParseResult();
        var rows = ParseCsv(text);
        if (rows.Count < 2) return result;
        var header = rows[0].Select(NormalizeHeader).ToList();
        int Col(params string[] names)
        {
            foreach (var name in names)
            {
                var index = header.FindIndex((h) => h == name || h == name.Replace("_", ""));
                if (index >= 0) return index;
            }
            return -1;
        }
        var idx = new Dictionary<string, int>();
        foreach (var (key, names) in Aliases) idx[key] = Col(names);
        if (idx["name"] < 0 && idx["nameEn"] < 0) { result.NoNameColumn = true; return result; }

        foreach (var row in rows.Skip(1))
        {
            string Value(string key) => idx[key] >= 0 && idx[key] < row.Count ? (row[idx[key]] ?? "").Trim() : "";
            var name = Cut(Value("name"), 120);
            var nameEn = Cut(Value("nameEn"), 120);
            if (name.Length == 0 && nameEn.Length == 0) { result.Skipped++; continue; }
            var latin = name.Length == 0 || name.All((c) => c <= 0x7F);
            var nameAr = name.Length > 0 ? name : nameEn;
            var nameLatin = nameEn.Length > 0 ? nameEn : (latin ? name : "");
            var isService = Flag(Value("service"));
            var taxRaw = Value("tax");
            var tax = taxRaw.Length == 0 ? 15 : (int)Clamp(Math.Round(Num(taxRaw)), 0, 100);
            var incRaw = Value("taxInclusive");
            var taxIncluded = incRaw.Length == 0 || Flag(incRaw);
            var price = Halalas(Value("price"));
            if (!taxIncluded && vatIncluded && tax > 0 && price > 0) price = (long)Math.Round(price * (100 + tax) / 100.0, MidpointRounding.AwayFromZero);
            var cost = Halalas(Value("cost"));
            var activeRaw = Value("active");
            var active = activeRaw.Length == 0 || Flag(activeRaw);
            var stopRaw = Value("stop");
            var stockRaw = Value("stock");
            var stock = isService ? 0 : (int)Clamp(Math.Round(Num(stockRaw)), 0, 1_000_000);
            var lowRaw = Value("low");
            var low = lowRaw.Length == 0 ? 5 : (int)Clamp(Math.Round(Num(lowRaw)), 0, 1_000_000);
            var unit = Cut(Value("unit"), 30);
            var description = Cut(Value("description"), 400);
            result.Products.Add(new Dictionary<string, object?>
            {
                ["name_ar"] = nameAr,
                ["name_en"] = nameLatin.Length > 0 ? nameLatin : nameAr,
                ["category"] = Cut(Value("category"), 60),
                ["sku"] = Cut(Value("sku"), 60),
                ["barcode"] = Cut(Value("barcode"), 64),
                ["unit"] = isService ? (unit.Length > 0 ? unit : "service") : unit,
                ["price"] = (long)Clamp(price, 0, 100_000_000),
                ["cost"] = (long)Clamp(cost, 0, 100_000_000),
                ["stock"] = stock,
                ["low_stock"] = low,
                ["expiry"] = Cut(Value("expiry"), 20),
                ["stop_sale"] = Flag(stopRaw),
                ["note"] = Cut(description.Length > 0 ? description : Value("note"), 200),
                ["description"] = description,
                ["discount"] = (int)Clamp(Math.Round(Num(Value("discount"))), 0, 100),
                ["tax"] = tax,
                ["active"] = active,
            });
        }
        return result;
    }

    public static List<Dictionary<string, object?>> SampleProducts() => new()
    {
        Sample("6281007000011", "قهوة عربية 250 جم", "Arabic Coffee 250g", "قهوة", "250 جم", 1995, 1450, 42, 8, "2027-05-01", "منتج أساسي", 0, 15),
        Sample("6281007000028", "حليب كامل الدسم 1 لتر", "Full Cream Milk 1L", "ألبان", "1 لتر", 550, 420, 120, 20, "2026-12-28", "يباع بسرعة", 0, 15),
        Sample("6281007000035", "بيض بلدي 30 حبة", "Farm Eggs 30pcs", "بيض", "30 حبة", 1895, 1550, 36, 10, "2027-01-15", "", 0, 15),
        Sample("6281007000042", "أرز بسمتي 5 كجم", "Basmati Rice 5kg", "مواد غذائية", "5 كجم", 3995, 3250, 18, 6, "2027-08-20", "عرض الجملة", 5, 15),
        Sample("6281007000059", "زيت دوار الشمس 1.5 لتر", "Sunflower Oil 1.5L", "زيوت", "1.5 لتر", 2295, 1870, 54, 12, "2027-03-10", "", 0, 15),
        Sample("6281007000066", "ماء معدني 600 مل", "Mineral Water 600ml", "مشروبات", "600 مل", 150, 80, 240, 40, "2027-06-01", "", 0, 15),
        Sample("6281007000073", "شاي أخضر 100 كيس", "Green Tea 100 bags", "مشروبات", "100 كيس", 1595, 1120, 27, 8, "2027-09-12", "", 0, 15),
        Sample("6281007000080", "تمر سكري 500 جم", "Sukari Dates 500g", "تمور", "500 جم", 2495, 1900, 22, 6, "2027-02-18", "منتج محلي", 0, 15),
        Sample("6281007000097", "دقيق فاخر 2 كجم", "Premium Flour 2kg", "مواد غذائية", "2 كجم", 1250, 920, 63, 15, "2027-04-05", "", 0, 15),
        Sample("6281007000103", "عصير برتقال 1 لتر", "Orange Juice 1L", "مشروبات", "1 لتر", 895, 610, 48, 10, "2026-12-24", "قريب الانتهاء", 10, 15),
        Sample("6281007000110", "جبن شيدر 200 جم", "Cheddar Cheese 200g", "ألبان", "200 جم", 1395, 1050, 31, 8, "2027-01-30", "", 0, 15),
        Sample("6281007000127", "مناديل ورقية 6 علب", "Tissue Boxes 6pcs", "منظفات", "6 علب", 1795, 1320, 44, 10, "", "", 0, 15),
        Sample("6281007000134", "صابون غسيل 3 لتر", "Laundry Detergent 3L", "منظفات", "3 لتر", 2195, 1650, 19, 6, "", "عرض عائلي", 0, 15),
        Sample("6281007000141", "بطاطس مقلية 1 كجم", "Frozen Fries 1kg", "مجمدة", "1 كجم", 1495, 1080, 0, 8, "2027-07-19", "نفذت الكمية", 0, 15),
        Sample("6281007000158", "شوكولاتة داكنة 100 جم", "Dark Chocolate 100g", "حلويات", "100 جم", 1195, 780, 12, 4, "2027-03-22", "إيقاف مؤقت", 0, 15, stop: true),
    };

    private static Dictionary<string, object?> Sample(string barcode, string ar, string en, string category, string unit,
        long price, long cost, int stock, int low, string expiry, string note, int discount, int tax, bool stop = false) => new()
    {
        ["barcode"] = barcode, ["name_ar"] = ar, ["name_en"] = en, ["category"] = category, ["unit"] = unit,
        ["price"] = price, ["cost"] = cost, ["stock"] = stock, ["low_stock"] = low, ["expiry"] = expiry,
        ["note"] = note, ["discount"] = discount, ["tax"] = tax, ["stop_sale"] = stop, ["active"] = true,
    };
}
