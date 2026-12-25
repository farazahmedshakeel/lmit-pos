using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;

namespace SnSPos.Native.Services;

public sealed record DispatchResult(bool Ok, string Error = "", string Message = "", bool Duplicate = false, bool Fallback = false);

/// <summary>Sends structured print jobs to network printers: SnS Print Agent (ESC/POS), Epson ePOS-Print and Star WebPRNT.</summary>
public static class PrinterDispatch
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(15) };

    private static string Money(long h) => (h / 100.0).ToString("0.00", System.Globalization.CultureInfo.InvariantCulture);
    private static string XmlEsc(string? v) => (v ?? "").Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;").Replace("'", "&apos;");

    private static JsonObject StoreBlock(SettingsData settings)
    {
        var seller = settings.Seller;
        return new JsonObject
        {
            ["name"] = string.IsNullOrWhiteSpace(seller.Name) ? "SnS POS" : seller.Name,
            ["branch"] = seller.BranchName ?? "",
            ["address"] = seller.Address ?? "",
            ["phone"] = settings.Store.Phone ?? "",
            ["vat"] = seller.Vat ?? "",
            ["crn"] = seller.Crn ?? "",
        };
    }

    public static JsonObject BuildTestDoc(SettingsData settings, bool ar)
    {
        var label = (string a, string e) => ar ? a : e;
        return new JsonObject
        {
            ["kind"] = "test",
            ["title"] = label("اختبار الطباعة", "TEST RECEIPT"),
            ["store"] = StoreBlock(settings),
            ["invoice"] = new JsonObject { ["number"] = "TEST", ["iso"] = DateTimeOffset.Now.ToString("yyyy-MM-ddTHH:mm:sszzz") },
            ["meta"] = new JsonArray
            {
                new JsonObject { ["label"] = label("التاريخ", "Date"), ["value"] = DateTime.Now.ToString("yyyy-MM-dd HH:mm") },
                new JsonObject { ["label"] = label("الحالة", "Status"), ["value"] = label("الطباعة تعمل", "Printer is working") },
            },
            ["items"] = new JsonArray
            {
                new JsonObject { ["name"] = label("صنف تجريبي", "Test item"), ["qty"] = 1, ["price"] = 1000, ["total"] = 1000 },
            },
            ["totals"] = new JsonArray
            {
                new JsonObject { ["label"] = label("الإجمالي", "TOTAL"), ["value"] = "10.00", ["bold"] = true },
            },
            ["footer"] = label("إيصال اختبار من نظام SnS", "Test receipt from SnS POS"),
            ["payment_method"] = "",
            ["qr"] = "",
        };
    }

    public static JsonObject BuildSaleDoc(SaleDetailResponse detail, SettingsData settings, string? branchName = null, bool duplicate = false, string type = "receipt")
    {
        var sale = detail.Sale;
        var r = settings.Receipt;
        var langAr = r.Lang == "ar" || (r.Lang != "en" && Loc.IsArabic);
        var label = (string a, string e) => langAr ? a : e;
        var isReturn = type == "refund" || string.Equals(sale.Kind, "return", StringComparison.OrdinalIgnoreCase);
        var title = isReturn ? label("إشعار مرتجع", "REFUND RECEIPT")
            : duplicate ? label("نسخة من الفاتورة", "RECEIPT COPY")
            : label("فاتورة ضريبية مبسطة", "SIMPLIFIED TAX INVOICE");
        var totals = new JsonArray
        {
            new JsonObject { ["label"] = label("الإجمالي قبل الخصم", "Subtotal"), ["value"] = Money(sale.Gross) },
        };
        if (sale.Discount > 0) totals.Add(new JsonObject { ["label"] = label("الخصم", "Discount"), ["value"] = "-" + Money(sale.Discount) });
        totals.Add(new JsonObject { ["label"] = label("الصافي قبل الضريبة", "Net (excl. VAT)"), ["value"] = Money(sale.Net) });
        totals.Add(new JsonObject { ["label"] = label("ضريبة القيمة المضافة", "VAT"), ["value"] = Money(sale.Vat) });
        totals.Add(new JsonObject { ["label"] = label("الإجمالي", "TOTAL"), ["value"] = Money(sale.Total), ["bold"] = true });
        if (sale.Paid > 0 && sale.Payment == "cash")
        {
            totals.Add(new JsonObject { ["label"] = label("المدفوع", "Paid"), ["value"] = Money(sale.Paid) });
            totals.Add(new JsonObject { ["label"] = label("الباقي", "Change"), ["value"] = Money(sale.ChangeDue) });
        }
        var meta = new JsonArray();
        if (r.ShowCashier && !string.IsNullOrWhiteSpace(sale.Cashier)) meta.Add(new JsonObject { ["label"] = label("الكاشير", "Cashier"), ["value"] = sale.Cashier });
        var branch = branchName ?? settings.Seller.BranchName;
        if (r.ShowBranch && !string.IsNullOrWhiteSpace(branch)) meta.Add(new JsonObject { ["label"] = label("الفرع", "Branch"), ["value"] = branch });
        if (!string.IsNullOrWhiteSpace(sale.Note)) meta.Add(new JsonObject { ["label"] = label("ملاحظة", "Note"), ["value"] = sale.Note });
        var items = new JsonArray();
        foreach (var it in detail.Items)
        {
            var name = langAr ? (string.IsNullOrWhiteSpace(it.NameAr) ? it.NameEn : it.NameAr) : (string.IsNullOrWhiteSpace(it.NameEn) ? it.NameAr : it.NameEn);
            items.Add(new JsonObject { ["name"] = name, ["qty"] = it.Qty, ["price"] = it.Price, ["total"] = it.LineTotal });
        }
        var iso = DateTimeOffset.FromUnixTimeMilliseconds(sale.Ts <= 0 ? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() : sale.Ts).ToString("yyyy-MM-ddTHH:mm:sszzz");
        return new JsonObject
        {
            ["kind"] = type,
            ["title"] = title,
            ["copy_label"] = duplicate ? label("نسخة مكررة", "DUPLICATE") : "",
            ["header"] = langAr ? r.HeaderAr : r.HeaderEn,
            ["footer"] = langAr ? r.FooterAr : r.FooterEn,
            ["footer2"] = langAr ? r.ThankYouAr : r.ThankYouEn,
            ["store"] = StoreBlock(settings),
            ["invoice"] = new JsonObject { ["number"] = sale.Number, ["iso"] = iso },
            ["hijri"] = r.ShowHijri ? sale.Hijri : "",
            ["meta"] = meta,
            ["items"] = items,
            ["totals"] = totals,
            ["payment"] = (r.ShowPayment || sale.Payment == "credit") ? (langAr ? UiLabels.Pay(sale.Payment) : UiLabels.Pay(sale.Payment)) : "",
            ["payment_method"] = sale.Payment,
            ["qr"] = sale.Qr,
        };
    }

    // ---------- Epson ePOS-Print XML ----------
    public static string EposXml(JsonNode doc, PrinterInfo printer, bool openDrawer = false)
    {
        var list = new List<string>();
        void Text(string? value, string align = "left", bool bold = false, bool dw = false, bool dh = false)
        {
            if (string.IsNullOrEmpty(value)) return;
            var attrs = (bold ? " font=\"font_b\"" : "") + (dw ? " width=\"2\"" : "") + (dh ? " height=\"2\"" : "");
            list.Add($"<alignment align=\"{align}\"/><text {attrs.Trim()}>{XmlEsc(value)}&#10;</text>");
        }
        list.Add("<initialize/>");
        var s = doc["store"];
        if (s is not null)
        {
            Text((string?)s["name"], "center", true, true, true);
            Text((string?)s["branch"], "center");
            Text((string?)s["address"], "center");
            var phone = (string?)s["phone"]; if (!string.IsNullOrWhiteSpace(phone)) Text("Tel: " + phone, "center");
            var vat = (string?)s["vat"]; if (!string.IsNullOrWhiteSpace(vat)) Text("VAT: " + vat, "center");
            var crn = (string?)s["crn"]; if (!string.IsNullOrWhiteSpace(crn)) Text("CR: " + crn, "center");
        }
        Text("------------------------------------------------");
        Text((string?)doc["title"], "center", true);
        Text((string?)doc["header"], "center");
        var inv = doc["invoice"];
        var num = (string?)inv?["number"];
        if (!string.IsNullOrWhiteSpace(num)) Text($"# {num}  {((string?)inv?["iso"] ?? "").PadRight(16).Substring(0, 16).Replace('T', ' ')}");
        var copyLabel = (string?)doc["copy_label"]; if (!string.IsNullOrWhiteSpace(copyLabel)) Text(copyLabel, "center", true);
        foreach (var row in doc["meta"] as JsonArray ?? new JsonArray())
        {
            var l = (string?)row?["label"];
            if (!string.IsNullOrWhiteSpace(l)) Text($"{l}: {(string?)row?["value"] ?? ""}");
        }
        Text("------------------------------------------------");
        foreach (var item in doc["items"] as JsonArray ?? new JsonArray())
        {
            Text((string?)item?["name"]);
            Text($"  {item?["qty"]} x {Money((long)Math.Round((double?)item?["price"] ?? 0))} = {Money((long)Math.Round((double?)item?["total"] ?? 0))}");
        }
        Text("------------------------------------------------");
        foreach (var row in doc["totals"] as JsonArray ?? new JsonArray())
        {
            var l = (string?)row?["label"];
            if (l is not null) Text($"{l}: {(string?)row?["value"] ?? ""}", bold: (bool?)row?["bold"] ?? false);
        }
        var payment = (string?)doc["payment"]; if (!string.IsNullOrWhiteSpace(payment)) Text("Payment: " + payment);
        var footer = (string?)doc["footer"]; if (!string.IsNullOrWhiteSpace(footer)) Text(footer, "center");
        var footer2 = (string?)doc["footer2"]; if (!string.IsNullOrWhiteSpace(footer2)) Text(footer2, "center");
        var copies = Math.Max(1, Math.Min(5, printer.Copies <= 0 ? 1 : printer.Copies));
        var body = string.Concat(list);
        var qr = (string?)doc["qr"];
        if (!string.IsNullOrWhiteSpace(qr)) body += $"<symbol type=\"qrcode_model_2\" level=\"level_m\" width=\"6\" align=\"center\">{XmlEsc(qr)}</symbol>";
        body += "<feed line=\"3\"/>";
        if (openDrawer) body += "<pulse drawer=\"drawer_1\" time=\"200\"/>";
        if (printer.Autocut) body += "<cut type=\"partial\"/>";
        while (copies-- > 1)
        {
            body += string.Concat(list);
            if (openDrawer) body += "<pulse drawer=\"drawer_1\" time=\"200\"/>";
            if (printer.Autocut) body += "<cut type=\"partial\"/>";
        }
        return "<?xml version=\"1.0\" encoding=\"utf-8\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\"><s:Body><epos-print xmlns=\"http://www.epson-pos.com/schemas/2011/03/epos-print\">" + body + "</epos-print></s:Body></s:Envelope>";
    }

    // ---------- Star WebPRNT XML ----------
    public static string StarXml(JsonNode doc, PrinterInfo printer, bool openDrawer = false)
    {
        var list = new List<string>();
        void Text(string? value, string align = "left", bool bold = false, bool dw = false, bool dh = false)
        {
            if (string.IsNullOrEmpty(value)) return;
            var attrs = (bold ? " emphasis=\"true\"" : "") + (dw ? " width=\"2\"" : "") + (dh ? " height=\"2\"" : "");
            list.Add($"<alignment position=\"{align}\"/><text{attrs}>{XmlEsc(value)}&#10;</text>");
        }
        var s = doc["store"];
        if (s is not null)
        {
            Text((string?)s["name"], "center", true, true, true);
            Text((string?)s["branch"], "center");
            Text((string?)s["address"], "center");
            var phone = (string?)s["phone"]; if (!string.IsNullOrWhiteSpace(phone)) Text("Tel: " + phone, "center");
            var vat = (string?)s["vat"]; if (!string.IsNullOrWhiteSpace(vat)) Text("VAT: " + vat, "center");
        }
        Text("------------------------------------------------");
        Text((string?)doc["title"], "center", true);
        var copyLabel = (string?)doc["copy_label"]; if (!string.IsNullOrWhiteSpace(copyLabel)) Text(copyLabel, "center", true);
        var inv = doc["invoice"];
        var num = (string?)inv?["number"];
        if (!string.IsNullOrWhiteSpace(num)) Text($"# {num}  {((string?)inv?["iso"] ?? "").PadRight(16).Substring(0, 16).Replace('T', ' ')}");
        foreach (var row in doc["meta"] as JsonArray ?? new JsonArray())
        {
            var l = (string?)row?["label"];
            if (l is not null) Text($"{l}: {(string?)row?["value"] ?? ""}");
        }
        Text("------------------------------------------------");
        foreach (var item in doc["items"] as JsonArray ?? new JsonArray())
        {
            Text((string?)item?["name"]);
            Text($"  {item?["qty"]} x {Money((long)Math.Round((double?)item?["price"] ?? 0))} = {Money((long)Math.Round((double?)item?["total"] ?? 0))}");
        }
        Text("------------------------------------------------");
        foreach (var row in doc["totals"] as JsonArray ?? new JsonArray())
        {
            var l = (string?)row?["label"];
            if (l is not null) Text($"{l}: {(string?)row?["value"] ?? ""}", bold: (bool?)row?["bold"] ?? false);
        }
        var payment = (string?)doc["payment"]; if (!string.IsNullOrWhiteSpace(payment)) Text("Payment: " + payment);
        var footer = (string?)doc["footer"]; if (!string.IsNullOrWhiteSpace(footer)) Text(footer, "center");
        var copies = Math.Max(1, Math.Min(5, printer.Copies <= 0 ? 1 : printer.Copies));
        var body = "<initialize/>" + string.Concat(list);
        var qr = (string?)doc["qr"];
        if (!string.IsNullOrWhiteSpace(qr)) body += $"<barcode type=\"qrcode\" level=\"m\" align=\"center\">{XmlEsc(qr)}</barcode>";
        body += "<feed lines=\"3\"/>";
        if (openDrawer) body += "<pulse drawer=\"drawer1\" time=\"200\"/>";
        if (printer.Autocut) body += "<cutpaper linefeed=\"1\" type=\"partial\"/>";
        while (copies-- > 1)
        {
            body += string.Concat(list);
            if (printer.Autocut) body += "<cutpaper linefeed=\"1\" type=\"partial\"/>";
        }
        return "<?xml version=\"1.0\" encoding=\"utf-8\"?><document xmlns=\"http://www.star-m.jp/starwebprnt/document\">" + body + "</document>";
    }

    private static string Endpoint(PrinterInfo printer, int fallbackPort)
    {
        var port = printer.Port > 0 ? printer.Port : fallbackPort;
        return $"http://{printer.Host}{(port > 0 && port != 80 ? ":" + port : "")}";
    }

    public static HttpRequestMessage AgentRequest(HttpMethod method, string url, string? token, HttpContent? content = null)
    {
        var req = new HttpRequestMessage(method, url) { Content = content };
        if (!string.IsNullOrWhiteSpace(token)) req.Headers.TryAddWithoutValidation("X-Print-Token", token.Trim());
        return req;
    }

    public static async Task<(bool Ok, string Error, string Version)> AgentHealthAsync()
    {
        var cfg = UiPrefs.Current;
        try
        {
            using var req = AgentRequest(HttpMethod.Get, cfg.AgentUrl.TrimEnd('/') + "/health", cfg.AgentToken);
            using var res = await Http.SendAsync(req);
            if (!res.IsSuccessStatusCode) return (false, $"HTTP {(int)res.StatusCode}", "");
            var text = await res.Content.ReadAsStringAsync();
            try
            {
                using var doc = JsonDocument.Parse(text);
                var version = doc.RootElement.TryGetProperty("version", out var v) ? v.GetString() ?? "" : "";
                return (true, "", version);
            }
            catch { return (true, "", ""); }
        }
        catch (Exception ex) { return (false, ex.Message, ""); }
    }

    public static async Task<DispatchResult> AgentProbeAsync(string host, int port)
    {
        var cfg = UiPrefs.Current;
        try
        {
            var json = JsonSerializer.Serialize(new { host, port });
            using var req = AgentRequest(HttpMethod.Post, cfg.AgentUrl.TrimEnd('/') + "/probe", cfg.AgentToken, new StringContent(json, Encoding.UTF8, "application/json"));
            using var res = await Http.SendAsync(req);
            var text = await res.Content.ReadAsStringAsync();
            try
            {
                using var doc = JsonDocument.Parse(text);
                var ok = doc.RootElement.TryGetProperty("ok", out var okProp) && okProp.ValueKind == JsonValueKind.True;
                var error = doc.RootElement.TryGetProperty("error", out var e) ? e.GetString() ?? "" : "";
                return new DispatchResult(ok, ok ? "" : (string.IsNullOrWhiteSpace(error) ? $"HTTP {(int)res.StatusCode}" : error));
            }
            catch { return new DispatchResult(false, $"HTTP {(int)res.StatusCode}"); }
        }
        catch (Exception ex) { return new DispatchResult(false, ex.Message); }
    }

    public static async Task<DispatchResult> DispatchAsync(PrinterInfo printer, JsonObject doc, string jobId)
    {
        var transport = printer.Transport ?? "agent";
        var payloadDoc = doc.DeepClone().AsObject();
        payloadDoc["openDrawer"] = printer.Drawer && ((string?)doc["payment_method"] == "cash" || (string?)doc["payment_method"] == "split");
        if (transport == "agent")
        {
            var cfg = UiPrefs.Current;
            if (string.IsNullOrWhiteSpace(cfg.AgentToken))
                return new DispatchResult(false, Loc.T("لم يتم إقران وكيل الطباعة بعد. افتح إعدادات الطابعة وأدخل رمز الوكيل.", "The print agent is not paired yet. Open printer settings and enter the agent token."));
            try
            {
                var body = new JsonObject
                {
                    ["job_id"] = jobId,
                    ["printer"] = new JsonObject
                    {
                        ["name"] = printer.Name, ["host"] = printer.Host, ["port"] = printer.Port > 0 ? printer.Port : 9100,
                        ["paper_width"] = printer.PaperWidth, ["copies"] = printer.Copies, ["autocut"] = printer.Autocut,
                        ["encoding"] = printer.Encoding, ["arabic"] = printer.Arabic,
                    },
                    ["doc"] = payloadDoc,
                };
                using var req = AgentRequest(HttpMethod.Post, cfg.AgentUrl.TrimEnd('/') + "/print", cfg.AgentToken, new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json"));
                using var res = await Http.SendAsync(req);
                var text = await res.Content.ReadAsStringAsync();
                var ok = false; var duplicate = false; var error = ""; var printed = false;
                try
                {
                    using var parsed = JsonDocument.Parse(text);
                    var root = parsed.RootElement;
                    ok = root.TryGetProperty("ok", out var okProp) && okProp.ValueKind == JsonValueKind.True;
                    duplicate = root.TryGetProperty("duplicate", out var dupProp) && dupProp.ValueKind == JsonValueKind.True;
                    printed = root.TryGetProperty("printed", out var pr) && pr.ValueKind == JsonValueKind.True;
                    if (root.TryGetProperty("error", out var errProp)) error = errProp.GetString() ?? "";
                    if (string.IsNullOrWhiteSpace(error) && root.TryGetProperty("message", out var msgProp)) error = msgProp.GetString() ?? "";
                }
                catch { if (!res.IsSuccessStatusCode) error = $"Agent HTTP {(int)res.StatusCode}"; }
                if (!res.IsSuccessStatusCode || !ok) return new DispatchResult(false, string.IsNullOrWhiteSpace(error) ? $"Agent HTTP {(int)res.StatusCode}" : error);
                if (duplicate) return new DispatchResult(true, Message: Loc.T("هذه النسخة طُبعت بالفعل ولم تُعد طباعتها.", "This job was already printed; it was not printed again."), Duplicate: true);
                _ = printed;
                return new DispatchResult(true, Message: Loc.T("تمت الطباعة", "Printed"));
            }
            catch (TaskCanceledException) { return new DispatchResult(false, Loc.T("انتهت مهلة وكيل الطباعة", "Print agent timed out")); }
            catch (Exception ex) { return new DispatchResult(false, Loc.T($"تعذر الوصول إلى وكيل الطباعة ({ex.Message})", $"Could not reach the print agent ({ex.Message})")); }
        }
        if (transport == "epson_epos")
        {
            var url = Endpoint(printer, 80) + "/cgi-bin/epos/service.cgi?devid=local_printer&timeout=10000";
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Post, url) { Content = new StringContent(EposXml(payloadDoc, printer, (bool?)payloadDoc["openDrawer"] ?? false), Encoding.UTF8, "text/xml") };
                req.Headers.TryAddWithoutValidation("SOAPAction", "\"\"");
                using var res = await Http.SendAsync(req);
                var text = await res.Content.ReadAsStringAsync();
                if (!res.IsSuccessStatusCode) return new DispatchResult(false, $"ePOS HTTP {(int)res.StatusCode}");
                if (!System.Text.RegularExpressions.Regex.IsMatch(text, "<response[^>]*success=\"true\"", System.Text.RegularExpressions.RegexOptions.IgnoreCase))
                    return new DispatchResult(false, Loc.T("رفض الطابعة أمر الطباعة (ePOS).", "The ePOS printer did not confirm the job."));
                return new DispatchResult(true, Message: Loc.T("تمت الطباعة عبر ePOS", "Printed through ePOS-Print"));
            }
            catch (TaskCanceledException) { return new DispatchResult(false, "ePOS timeout"); }
            catch { return new DispatchResult(false, Loc.T("تعذر الوصول إلى طابعة ePOS. تحقق من الشبكة.", "Could not reach the ePOS printer. Check the network.")); }
        }
        if (transport == "star_webprnt")
        {
            var url = Endpoint(printer, 80) + "/StarWebPRNT/SendMessage";
            try
            {
                using var res = await Http.PostAsync(url, new StringContent(StarXml(payloadDoc, printer, (bool?)payloadDoc["openDrawer"] ?? false), Encoding.UTF8, "text/xml"));
                var text = await res.Content.ReadAsStringAsync();
                if (!res.IsSuccessStatusCode) return new DispatchResult(false, $"WebPRNT HTTP {(int)res.StatusCode}");
                if (System.Text.RegularExpressions.Regex.IsMatch(text, "<error", System.Text.RegularExpressions.RegexOptions.IgnoreCase))
                    return new DispatchResult(false, Loc.T("رفضت طابعة Star الأمر.", "The Star printer did not confirm the job."));
                return new DispatchResult(true, Message: Loc.T("تمت الطباعة عبر Star WebPRNT", "Printed through Star WebPRNT"));
            }
            catch (TaskCanceledException) { return new DispatchResult(false, "WebPRNT timeout"); }
            catch { return new DispatchResult(false, Loc.T("تعذر الوصول إلى طابعة Star WebPRNT. تحقق من الشبكة.", "Could not reach the Star WebPRNT printer. Check the network.")); }
        }
        return new DispatchResult(false, Loc.T("نوع الاتصال غير مدعوم لهذه الطابعة.", "This printer transport is not supported."));
    }

    /// <summary>Record the job in the store log, send it to the printer, then update the job and printer status.</summary>
    public static async Task<DispatchResult> RunJobAsync(ApiClient api, PrinterInfo printer, JsonObject doc, string type, int? saleId = null, int? existingJobId = null, string? existingJobKey = null)
    {
        if (printer.Transport == "browser") return new DispatchResult(false, Fallback: true);
        if (!printer.Enabled) return new DispatchResult(false, Loc.T("الطابعة معطلة.", "This printer is disabled."));
        int jobId; string jobKey;
        try
        {
            if (existingJobId is int existing)
            {
                using var retryDoc = JsonDocument.Parse(await api.SendRawAsync(HttpMethod.Post, $"/api/print-jobs/{existing}/retry", "{}"));
                var job = retryDoc.RootElement.GetProperty("job");
                jobId = job.GetProperty("id").GetInt32();
                jobKey = job.GetProperty("job_id").GetString() ?? existingJobKey ?? "";
            }
            else
            {
                jobKey = Guid.NewGuid().ToString();
                var body = new { job_id = jobKey, type, printer_id = printer.Id, sale_id = saleId, payload = doc };
                using var res = JsonDocument.Parse(await api.SendRawAsync(HttpMethod.Post, "/api/print-jobs", JsonSerializer.Serialize(body)));
                var job = res.RootElement.GetProperty("job");
                jobId = job.GetProperty("id").GetInt32();
                jobKey = job.TryGetProperty("job_id", out var jk) && jk.GetString() is string s && s.Length > 0 ? s : jobKey;
            }
        }
        catch (Exception ex)
        {
            return new DispatchResult(false, Loc.T("تعذر تسجيل مهمة الطباعة: ", "Could not create the print job: ") + ex.Message);
        }
        var result = await DispatchAsync(printer, doc, jobKey);
        try
        {
            await api.SendRawAsync(HttpMethod.Patch, $"/api/print-jobs/{jobId}", JsonSerializer.Serialize(new { status = result.Ok ? "completed" : "failed", error = result.Ok ? "" : (result.Error ?? "Print failed").Truncate(300) }));
        }
        catch { /* job log is best effort after the attempt */ }
        try
        {
            await api.SendRawAsync(HttpMethod.Post, $"/api/printers/{printer.Id}/status", JsonSerializer.Serialize(new { ok = result.Ok, message = result.Ok ? "" : (result.Error ?? "").Truncate(300), kind = "job" }));
        }
        catch { /* status is best effort */ }
        return result;
    }

    public static async Task<JsonObject> BuildReportDocAsync(ApiClient api, CashSession session, SettingsData settings)
    {
        bool ar = Loc.IsArabic;
        var label = (string a, string e) => ar ? a : e;
        return await Task.FromResult(new JsonObject
        {
            ["kind"] = "register_report",
            ["title"] = label("تقرير إغلاق الصندوق", "REGISTER REPORT"),
            ["store"] = StoreBlock(settings),
            ["invoice"] = new JsonObject { ["number"] = session.Register ?? "", ["iso"] = DateTimeOffset.FromUnixTimeMilliseconds(session.ClosedAt ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()).ToString("yyyy-MM-ddTHH:mm:sszzz") },
            ["meta"] = new JsonArray
            {
                new JsonObject { ["label"] = label("الكاشير", "Cashier"), ["value"] = session.Employee ?? "" },
                new JsonObject { ["label"] = label("الحالة", "Status"), ["value"] = session.Status ?? "" },
                new JsonObject { ["label"] = label("عدد الفواتير", "Sales"), ["value"] = (session.SalesCount).ToString() },
            },
            ["items"] = new JsonArray(),
            ["totals"] = new JsonArray
            {
                new JsonObject { ["label"] = label("الرصيد الافتتاحي", "Opening"), ["value"] = Money(session.Opening) },
                new JsonObject { ["label"] = label("مبيعات نقدية", "Cash sales"), ["value"] = Money(session.CashSales) },
                new JsonObject { ["label"] = label("مبيعات بطاقة", "Card sales"), ["value"] = Money(session.CardSales) },
                new JsonObject { ["label"] = label("مرتجعات نقدية", "Cash refunds"), ["value"] = Money(session.CashRefunds) },
                new JsonObject { ["label"] = label("المصروفات", "Expenses"), ["value"] = Money(session.Expenses) },
                new JsonObject { ["label"] = label("إجمالي المبيعات", "Total sales"), ["value"] = Money(session.Total) },
                new JsonObject { ["label"] = label("الضريبة", "VAT"), ["value"] = Money(session.Vat) },
                new JsonObject { ["label"] = label("النقد المتوقع", "Expected cash"), ["value"] = Money(session.ExpectedValue), ["bold"] = true },
                new JsonObject { ["label"] = label("النقد الفعلي", "Counted cash"), ["value"] = Money(session.CountedValue) },
                new JsonObject { ["label"] = label("الفرق", "Difference"), ["value"] = Money(session.DifferenceValue), ["bold"] = true },
            },
            ["footer"] = ar ? settings.Receipt.FooterAr : settings.Receipt.FooterEn,
            ["payment_method"] = "",
            ["qr"] = "",
        });
    }

    private static string Truncate(this string s, int max) => s.Length <= max ? s : s[..max];
}

/// <summary>Picks the right receipt pipeline: network printers first (agent/ePOS/Star), then Windows printing.</summary>
public static class ReceiptPrinting
{
    /// <summary>Customer receipt flow. Shows the real receipt preview first when the
    /// receipt preview switch is ON; otherwise prints directly with the same pipeline.</summary>
    public static async Task<string> PrintWithPreviewAsync(Window? owner, AppSession session, SaleDetailResponse detail, bool duplicate = false, string? type = null)
    {
        if (UiPrefs.Current.ShowReceiptPreview && !App.SelfTest)
        {
            Views.ReceiptPreviewWindow? win = null;
            win = new Views.ReceiptPreviewWindow(detail, session.Settings, showDuplicate: true,
                printAction: (dup) => PrintSaleAsync(win, session, detail, dup, type))
            {
                Owner = owner,
            };
            win.ShowDialog();
            return "";
        }
        return await PrintSaleAsync(owner, session, detail, duplicate, type);
    }

    public static async Task<string> PrintSaleAsync(Window? owner, AppSession session, SaleDetailResponse detail, bool duplicate = false, string? type = null)
    {
        try
        {
            var printers = await session.Api.GetAsync<PrintersResponse>("/api/printers");
            // Same rule as the web app: the default printer of this branch, else any default printer.
            var list = printers.Printers.Where((p) => p.Enabled && p.Transport != "browser").ToList();
            var printer = list.FirstOrDefault((p) => p.BranchId == session.BranchId && p.IsDefault)
                ?? list.FirstOrDefault((p) => p.IsDefault);
            if (printer is not null)
            {
                var doc = PrinterDispatch.BuildSaleDoc(detail, session.Settings, session.BranchName, duplicate, type ?? (duplicate ? "duplicate" : "receipt"));
                var res = await PrinterDispatch.RunJobAsync(session.Api, printer, doc, type ?? (duplicate ? "duplicate" : "receipt"), detail.Sale.Id);
                return res.Ok ? "" : (res.Error ?? "");
            }
        }
        catch { /* fall back to Windows printing */ }
        var ok = PrintService.PrintReceipt(owner ?? Application.Current.MainWindow, detail, session.Settings, duplicate);
        return ok ? "" : Loc.T("لم يكتمل الإيصال. البيع محفوظ بأمان. أعد الطباعة من شاشة المبيعات.", "The receipt did not finish printing. The sale is saved safely. Print it again from Sales.");
    }
}
