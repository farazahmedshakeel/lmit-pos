using System.IO;
using System.Text.Json;
using System.Windows;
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
                log.Add("insights: ok=" + ins.RootElement.ValueKind);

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

    private static async Task UiSmokeAsync(ApiClient api, ApiState state, MainWindow window, List<string> log)
    {
        var shell = new MainShell(api, state, () => Task.CompletedTask);
        window.RootHost.Content = shell;
        await Task.Delay(900);
        log.Add("ui: shell + dashboard loaded");
        var keys = new[] { "pos", "products", "sales", "customers", "suppliers", "purchases", "cash", "expenses", "reports", "insights", "employees", "branches", "settings", "advanced", "dashboard" };
        foreach (var key in keys)
        {
            shell.ShowPageForTest(key);
            await Task.Delay(key is "pos" or "reports" or "settings" ? 1000 : 500);
            log.Add("ui page " + key + ": ok");
        }
        window.RootHost.Content = null;
        await Task.Delay(150);
    }
}
