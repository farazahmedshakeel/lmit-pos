using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Documents;
using SnSPos.Native.Views;

namespace SnSPos.Native.Services;

/// <summary>Non-interactive runtime check used by the Windows CI runner (--selftest).</summary>
public static class SelfTestRunner
{
    private static int? IdOf(JsonElement element, string? wrapper = null)
    {
        var root = element;
        if (wrapper is not null && element.TryGetProperty(wrapper, out var inner)) root = inner;
        if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("id", out var id) && id.TryGetInt32(out var value)) return value;
        return null;
    }

    public static async Task<int> RunAsync(ApiClient api, string outputPath, MainWindow? window = null)
    {
        var log = new List<string>();
        var ok = false;
        var error = "";
        try
        {
            var state = await api.GetStateAsync();
            log.Add($"state: authed={state.Authed} needsSetup={state.NeedsSetup} branches={state.Branches.Count}");
            if (!state.Authed) throw new Exception("Local test session is not authenticated.");
            var branchId = state.Branches.FirstOrDefault()?.Id ?? 1;

            var settings = await api.GetAsync<SettingsResponse>("/api/settings");
            if (string.IsNullOrWhiteSpace(settings.Settings.Seller.Vat))
            {
                var name = string.IsNullOrWhiteSpace(settings.Settings.Seller.Name) ? "SnS Selftest" : settings.Settings.Seller.Name;
                await api.PutAsync<SettingsResponse>("/api/settings", new { seller = new { name, vat = "300000000000003" }, store = new { currency = "SAR" } });
                log.Add("settings: test VAT seeded");
            }
            log.Add("settings: loaded");

            var barcode = "ST-" + Guid.NewGuid().ToString("N")[..10];
            var productRes = await api.PostAsync<JsonElement>("/api/products", new
            {
                name_ar = "منتج اختبار", name_en = "Selftest item", barcode, price = 1150, cost = 700, stock = 10, low_stock = 2, tax = 15, active = true, branch_id = branchId,
            });
            var productId = IdOf(productRes, "product") ?? IdOf(productRes);
            if (productId is null)
            {
                using var pd = JsonDocument.Parse(await api.GetRawAsync($"/api/products?branch={branchId}"));
                if (pd.RootElement.TryGetProperty("products", out var arr) && arr.ValueKind == JsonValueKind.Array)
                    foreach (var p in arr.EnumerateArray())
                        if (p.TryGetProperty("barcode", out var bc) && bc.GetString() == barcode) productId = p.GetProperty("id").GetInt32();
            }
            if (productId is null) throw new Exception("Product creation did not return an id.");
            log.Add($"product: created id={productId.Value}");

            var sale = await api.PostAsync<SaleDetailResponse>("/api/sales", new
            {
                items = new[] { new { id = productId.Value, qty = 2, discount = 0 } },
                discount = 0, payment = "cash", paid = 5000, cashier = "Selftest", branch_id = branchId, client_ref = Guid.NewGuid().ToString(),
            });
            if (sale.Sale.Id <= 0) throw new Exception("Sale was not saved.");
            log.Add($"sale: {sale.Sale.Number} total={sale.Sale.Total} change={sale.Sale.ChangeDue}");
            var detail = await api.GetAsync<SaleDetailResponse>($"/api/sales/{sale.Sale.Id}");
            log.Add($"sale detail: items={detail.Items.Count} payments={detail.Payments.Count}");

            var ret = await api.PostAsync<JsonElement>("/api/returns", new
            {
                sale_id = sale.Sale.Id, items = new[] { new { product_id = productId.Value, qty = 1 } }, refund_method = "cash", reason = "selftest", branch_id = branchId,
            });
            log.Add("return: " + (ret.TryGetProperty("return", out var retObj) && retObj.TryGetProperty("number", out var rn) ? rn.GetString() : "saved"));

            // Split payment with a changed line price, a line note and an invoice note.
            using (var sd = JsonDocument.Parse(await api.SendRawAsync(System.Net.Http.HttpMethod.Post, "/api/sales", JsonSerializer.Serialize(new
            {
                items = new[] { new { id = productId.Value, qty = 1, discount = 0, price = 1000, note = "gift wrap" } },
                discount = 0, payment = "split",
                payments = new[] { new { method = "card", amount = 500 }, new { method = "cash", amount = 650 } },
                note = "Selftest invoice note", cashier = "Selftest", branch_id = branchId, client_ref = Guid.NewGuid().ToString(),
            }))))
            {
                if (!sd.RootElement.TryGetProperty("sale", out var ssale) || ssale.GetProperty("payment").GetString() != "split")
                    throw new Exception("Split sale was not saved as a split payment.");
                if (!sd.RootElement.TryGetProperty("payments", out var spays) || spays.GetArrayLength() < 2)
                    throw new Exception("Split sale did not keep both payments.");
                log.Add($"split sale: payments={spays.GetArrayLength()}");
            }

            // Product CSV parser and import.
            var csvBarcode = "CSV-" + Guid.NewGuid().ToString("N")[..10];
            var csvParsed = ProductCsv.Parse("name_ar,name_en,barcode,price,cost,stock\nمنتج مستورد,Imported item," + csvBarcode + ",15.00,10.00,7\n", true);
            if (csvParsed.Products.Count != 1 || Convert.ToInt64(csvParsed.Products[0]["price"]) != 1500 || Convert.ToInt64(csvParsed.Products[0]["cost"]) != 1000)
                throw new Exception("CSV parser result is not correct.");
            await api.PostAsync<JsonElement>("/api/products/import", new { products = csvParsed.Products, branch_id = branchId });
            log.Add("product csv: parsed and imported");

            var held = await api.PostAsync<JsonElement>("/api/held", new
            {
                label = "Selftest held", payload = new { cart = new[] { new { product_id = productId.Value, qty = 1 } }, discount = 0, payment = "cash" }, branch_id = branchId,
            });
            var heldId = IdOf(held) ?? throw new Exception("Held invoice did not return an id.");
            var heldList = await api.GetAsync<HeldResponse>($"/api/held?branch={branchId}");
            if (!heldList.Held.Any((h) => h.Id == heldId)) throw new Exception("Held invoice is not in the list.");
            await api.DeleteAsync($"/api/held/{heldId}?branch={branchId}");
            heldList = await api.GetAsync<HeldResponse>($"/api/held?branch={branchId}");
            if (heldList.Held.Any((h) => h.Id == heldId)) throw new Exception("Held invoice was not deleted.");
            log.Add("held: create/list/delete ok");

            var expenseRes = await api.PostAsync<JsonElement>("/api/expenses", new { name = "Selftest expense", category = "Test", amount = 500, payment = "cash", branch_id = branchId });
            var expenseId = IdOf(expenseRes, "expense") ?? IdOf(expenseRes) ?? throw new Exception("Expense was not saved.");
            await api.DeleteAsync($"/api/expenses/{expenseId}");
            log.Add("expense: create/delete ok");

            var cash = await api.GetAsync<CashResponse>($"/api/cash?branch={branchId}");
            log.Add($"cash: open={(cash.Session is not null)} recent={cash.Recent.Count}");

            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var from = now - 7L * 24 * 3600 * 1000;
            foreach (var kind in new[] { "sales_daily", "vat", "inventory", "profit" })
            {
                using var rep = JsonDocument.Parse(await api.GetRawAsync($"/api/reports?kind={kind}&from={from}&to={now + 60000}&branch={branchId}"));
                var rows = rep.RootElement.TryGetProperty("rows", out var rr) && rr.ValueKind == JsonValueKind.Array ? rr.GetArrayLength() : -1;
                if (rows < 0) throw new Exception($"Report {kind} returned no rows array.");
                log.Add($"report {kind}: rows={rows}");
            }

            using (var ins = JsonDocument.Parse(await api.GetRawAsync("/api/insights")))
            {
                foreach (var key in new[] { "daily", "weekly", "forecast", "suggestions", "reconcile", "monitoring", "alerts", "notifications" })
                    if (!ins.RootElement.TryGetProperty(key, out _)) throw new Exception($"Insights reply has no {key}.");
                log.Add("insights: overview, stock, monitor and reconcile data ok");
            }

            // Smart Center: automation settings, assistant and bank settlements
            using (var auto = JsonDocument.Parse(await api.GetRawAsync("/api/automation")))
            {
                if (!auto.RootElement.TryGetProperty("automation", out var aroot) || !aroot.TryGetProperty("low_stock", out _))
                    throw new Exception("Automation reply is not valid.");
            }
            await api.PutAsync<JsonElement>("/api/automation", new { automation = new { low_stock = new { use_forecast = true, days_left = 5 } } });
            var autoReply = await api.SendRawAsync(System.Net.Http.HttpMethod.Post, "/api/assistant", JsonSerializer.Serialize(new { question = "What are today's sales?", lang = "en" }));
            using (var ans = JsonDocument.Parse(autoReply))
            {
                if (!ans.RootElement.TryGetProperty("answer", out var ansEl) || ansEl.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(ansEl.GetString()))
                    throw new Exception("Assistant did not answer.");
            }
            log.Add("automation + assistant: ok");
            var day = DateTimeOffset.UtcNow.AddHours(3).ToString("yyyy-MM-dd");
            await api.PutAsync<JsonElement>("/api/settlements", new { day, amount = 0 });
            log.Add("settlement: saved");

            // Printers: create, list, status report and delete
            var created = await api.PostAsync<PrinterResponse>("/api/printers", new
            {
                name = "Selftest printer", transport = "agent", host = "127.0.0.1", port = 9100, branch_id = branchId,
                paper_width = "80", copies = 1, enabled = true, is_default = false, autocut = true, arabic = true,
            });
            var printerId = created.Printer?.Id ?? throw new Exception("Printer creation did not return an id.");
            var printers = await api.GetAsync<PrintersResponse>("/api/printers");
            if (!printers.Printers.Any((p) => p.Id == printerId)) throw new Exception("Printer is not in the list.");
            await api.PostAsync<JsonElement>($"/api/printers/{printerId}/status", new { ok = false, message = "selftest", kind = "test" });
            using (var jobs = JsonDocument.Parse(await api.GetRawAsync("/api/print-jobs?limit=5")))
            {
                if (!jobs.RootElement.TryGetProperty("jobs", out var jarr) || jarr.ValueKind != JsonValueKind.Array)
                    throw new Exception("Print jobs reply is not valid.");
            }
            await api.DeleteAsync($"/api/printers/{printerId}");
            log.Add("printers: create/list/status/delete ok");

            // Movable and immovable assets: create, list, update and delete.
            var movable = await api.PostAsync<AssetResponse>("/api/assets", new { kind = "movable", name = "Selftest fridge", category = "Equipment", branch_id = branchId, cost = 150000, current_value = 120000, status = "in_use" });
            var assetId = movable.Asset?.Id ?? throw new Exception("Asset creation did not return an id.");
            await api.PostAsync<AssetResponse>("/api/assets", new { kind = "immovable", name = "Selftest shop", category = "Building", branch_id = branchId, cost = 5000000, current_value = 5000000, status = "in_use" });
            var assets = await api.GetAsync<AssetsResponse>($"/api/assets?branch={branchId}");
            if (!assets.Assets.Any((a) => a.Id == assetId) || assets.Totals.Immovable <= 0) throw new Exception("Assets list is not correct.");
            await api.PutAsync<AssetResponse>($"/api/assets/{assetId}", new { name = "Selftest fridge updated", current_value = 110000 });
            await api.DeleteAsync($"/api/assets/{assetId}");
            log.Add("assets: create/list/update/delete ok");

            // Receipt templates must render content for both printer pipelines.
            var sample = PrintService.SampleDetail("Selftest");
            var receiptSettings = (await api.GetAsync<SettingsResponse>("/api/settings")).Settings;
            var receiptDoc = PrintService.BuildReceiptFor(sample, receiptSettings);
            if (receiptDoc.Blocks.Count == 0 || receiptDoc.PageWidth <= 0) throw new Exception("The receipt template is empty.");
            // 58mm and 80mm widths must produce different paper sizes, and the
            // receipt must carry the ZATCA QR image built from the stored payload.
            var settings80 = CloneSettings(receiptSettings);
            settings80.Receipt.Width = "80";
            var settings58 = CloneSettings(receiptSettings);
            settings58.Receipt.Width = "58";
            var doc80 = PrintService.BuildReceiptFor(sample, settings80);
            var doc58 = PrintService.BuildReceiptFor(sample, settings58);
            if (Math.Abs(doc80.PageWidth - 302.36) > 2) throw new Exception("80mm receipt width is not correct: " + doc80.PageWidth);
            if (Math.Abs(doc58.PageWidth - 219.21) > 2) throw new Exception("58mm receipt width is not correct: " + doc58.PageWidth);
            if (!HasQrImage(doc58) || !HasQrImage(doc80)) throw new Exception("Receipt QR image is missing.");
            var receiptTextAr = DocumentText(doc58);
            if (!receiptTextAr.Contains("قهوة عربية") && !receiptTextAr.Contains("Arabic coffee")) throw new Exception("Receipt item text is missing.");
            if (!receiptTextAr.Contains("TOTAL") && !receiptTextAr.Contains("الإجمالي")) throw new Exception("Receipt total is missing.");
            // Changing the template must rebuild the document (different blocks/layout).
            var settingsModern = CloneSettings(settings58);
            settingsModern.Receipt.Layout = "modern";
            settingsModern.Receipt.Width = "a4";
            var docA4 = PrintService.BuildReceiptFor(sample, settingsModern);
            if (docA4.PageWidth <= doc80.PageWidth || !HasQrImage(docA4)) throw new Exception("A4 receipt template is not complete.");
            var sampleQr = PrintService.QrImage(sample.Sale.Qr);
            if (sampleQr is null) throw new Exception("Sample receipt QR did not render.");
            if (PrintService.QrImage("") is not null) throw new Exception("Empty QR payload must not render.");
            var selftestBranchName = state.Branches.FirstOrDefault((b) => b.Id == branchId)?.Name ?? "";
            var saleDoc = PrinterDispatch.BuildSaleDoc(sample, receiptSettings, selftestBranchName, false, "receipt");
            if (saleDoc["items"] is not System.Text.Json.Nodes.JsonArray docItems || docItems.Count == 0 || saleDoc["totals"] is not System.Text.Json.Nodes.JsonArray docTotals || docTotals.Count == 0)
                throw new Exception("The ESC/POS receipt document is missing items or totals.");
            log.Add("receipt templates: ok");

            var backup = await Backend.Current.CreateBackupAsync();
            if (!backup.Ok || backup.Backup is null) throw new Exception("Verified database backup failed: " + backup.Message);
            log.Add("backup: " + backup.Backup.Name);

            if (window is not null)
            {
                await UiSmokeAsync(api, state, window, log);
                log.Add("ui: all screens opened");
            }

            ok = true;
            log.Add("all checks passed");
        }
        catch (Exception ex)
        {
            error = ex.GetType().Name + ": " + ex.Message;
            log.Add("failed: " + error);
        }
        try
        {
            var dir = Path.GetDirectoryName(outputPath);
            if (!string.IsNullOrWhiteSpace(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(outputPath, JsonSerializer.Serialize(new { ok, error, log }, new JsonSerializerOptions { WriteIndented = true }));
        }
        catch { /* the exit code still reports the result */ }
        return ok ? 0 : 1;
    }

    private static SettingsData CloneSettings(SettingsData source)
        => JsonSerializer.Deserialize<SettingsData>(JsonSerializer.Serialize(source)) ?? new SettingsData();

    private static bool HasQrImage(FlowDocument doc) => HasQrBlocks(doc.Blocks);

    private static bool HasQrBlocks(BlockCollection blocks)
    {
        foreach (var block in blocks)
        {
            if (block is BlockUIContainer { Child: Image img } && AutomationProperties.GetName(img) == "receipt-qr") return true;
            if (block is Table table && table.RowGroups.Any((g) => g.Rows.Any((r) => r.Cells.Any((c) => HasQrBlocks(c.Blocks))))) return true;
            if (block is Section section && HasQrBlocks(section.Blocks)) return true;
            if (block is List list && list.ListItems.Any((li) => HasQrBlocks(li.Blocks))) return true;
        }
        return false;
    }

    private static string DocumentText(FlowDocument doc) => new TextRange(doc.ContentStart, doc.ContentEnd).Text;

    private static async Task UiSmokeAsync(ApiClient api, ApiState state, MainWindow window, List<string> log)
    {
        var shell = new MainShell(api, state, () => Task.CompletedTask);
        window.RootHost.Content = shell;
        await Task.Delay(900);
        log.Add("ui: shell + dashboard loaded");
        var keys = new[] { "pos", "products", "sales", "customers", "suppliers", "purchases", "cash", "expenses", "assets", "reports", "insights", "employees", "branches", "settings", "advanced", "dashboard" };
        foreach (var key in keys)
        {
            shell.ShowPageForTest(key);
            await Task.Delay(key is "pos" or "reports" or "settings" ? 1000 : 500);
            log.Add("ui page " + key + ": ok");
        }
        // Smart Center tabs render from the live insights reply.
        var session = new AppSession(api, state);
        await session.ReloadAsync();
        var insights = new InsightsView(session);
        window.RootHost.Content = insights;
        await Task.Delay(900);
        foreach (var tab in new[] { "stock", "monitor", "reconcile", "ask", "overview" })
        {
            insights.ShowTabForTest(tab);
            await Task.Delay(250);
            log.Add("ui smart tab " + tab + ": ok");
        }
        // Receipt preview rebuilds from live sale data and settings changes.
        {
            var preview = new ReceiptPreviewWindow(PrintService.SampleDetail("Selftest"), session.Settings);
            var first = preview.ReceiptDocument ?? throw new Exception("Receipt preview has no document.");
            var preview58 = CloneSettings(session.Settings);
            preview58.Receipt.Width = "58";
            preview58.Receipt.Lang = "en";
            preview.UpdateReceipt(PrintService.SampleDetail("Selftest"), preview58);
            var second = preview.ReceiptDocument ?? throw new Exception("Receipt preview lost its document on update.");
            if (Math.Abs(second.PageWidth - 219.21) > 2) throw new Exception("Receipt preview did not apply the 58mm setting: " + second.PageWidth);
            if (!HasQrImage(second)) throw new Exception("Receipt preview QR is missing.");
            var preview80 = CloneSettings(session.Settings);
            preview80.Receipt.Width = "80";
            preview.UpdateReceipt(PrintService.SampleDetail("Selftest"), preview80, showDuplicate: false);
            var third = preview.ReceiptDocument ?? throw new Exception("Receipt preview lost its document on second update.");
            if (Math.Abs(third.PageWidth - 302.36) > 2) throw new Exception("Receipt preview did not apply the 80mm setting: " + third.PageWidth);
            if (first == second) throw new Exception("Receipt preview did not rebuild on settings change.");
            preview.Close();
            log.Add("ui receipt preview: width switch, QR and live rebuild ok");
            await Task.Delay(100);
        }
        // Print preview switches: independent values must survive a save/reload cycle.
        {
            var prefs = UiPrefs.Current;
            var oldReceipt = prefs.ReceiptPreview;
            var oldLabel = prefs.LabelPreview;
            var oldReport = prefs.ReportPreview;
            var oldMode = prefs.PrintMode;
            prefs.SetPreview("receipt", true);
            prefs.SetPreview("label", false);
            prefs.SetPreview("report", true);
            prefs.Save();
            UiPrefs.Reload();
            if (!UiPrefs.Current.ShowReceiptPreview || UiPrefs.Current.ShowLabelPreview || !UiPrefs.Current.ShowReportPreview)
                throw new Exception("Print preview settings did not persist after reload.");
            UiPrefs.Current.SetPreview("receipt", false);
            UiPrefs.Current.SetPreview("label", true);
            UiPrefs.Current.SetPreview("report", false);
            UiPrefs.Current.Save();
            UiPrefs.Reload();
            if (UiPrefs.Current.ShowReceiptPreview || !UiPrefs.Current.ShowLabelPreview || UiPrefs.Current.ShowReportPreview)
                throw new Exception("Print preview settings are not independent.");
            var restore = UiPrefs.Current;
            restore.ReceiptPreview = oldReceipt;
            restore.LabelPreview = oldLabel;
            restore.ReportPreview = oldReport;
            restore.PrintMode = oldMode;
            restore.Save();
            UiPrefs.Reload();
            log.Add("print preview prefs: independent switches persist across reload ok");
        }
        // New native windows build without errors (not shown).
        foreach (var (name, factory) in new (string, Func<Window>)[]
        {
            ("label designer", () => new LabelDesignerWindow(session)),
            ("label roll preview", () => new LabelRollPreviewWindow(null, new[] { new Product { Id = 1, NameAr = "منتج", NameEn = "Item", Barcode = "123456789012", Price = 1150 } }, new LabelPrefs(), session.Settings)),
            ("document preview", () => new DocumentPreviewWindow(null, "Preview test", PrintService.BuildReceiptFor(PrintService.SampleDetail("Selftest"), session.Settings), () => false)),
            ("printers", () => new PrintersWindow(session)),
            ("automation", () => new AutomationWindow(session)),
            ("alerts", () => new AlertsWindow(session)),
            ("receipt preview", () => new ReceiptPreviewWindow(PrintService.SampleDetail("Selftest"), session.Settings)),
        })
        {
            var w = factory();
            w.Close();
            log.Add("ui window " + name + ": ok");
            await Task.Delay(100);
        }
        // Login screen: a fresh computer shows the store link, and the password
        // can be shown and hidden again without losing the typed text.
        var loginView = new LoginView(api, new ApiState { NeedsEnrolment = true, NeedsSetup = false }, () => Task.CompletedTask);
        if (loginView.StoreWrap.Visibility != Visibility.Visible) throw new Exception("Store link is hidden on a fresh computer.");
        loginView.PassBox.Password = "selftest-pass";
        loginView.ShowPassButton.RaiseEvent(new RoutedEventArgs(System.Windows.Controls.Button.ClickEvent));
        if (loginView.PassVisible.Visibility != Visibility.Visible || loginView.PassVisible.Text != "selftest-pass")
            throw new Exception("Show password did not show the typed password.");
        loginView.ShowPassButton.RaiseEvent(new RoutedEventArgs(System.Windows.Controls.Button.ClickEvent));
        if (loginView.PassBox.Visibility != Visibility.Visible || loginView.PassBox.Password != "selftest-pass" || loginView.PassVisible.Visibility == Visibility.Visible)
            throw new Exception("Hide password did not restore the password field.");
        log.Add("ui login: store link visible, password show/hide ok");
        window.RootHost.Content = null;
        await Task.Delay(150);
    }
}
