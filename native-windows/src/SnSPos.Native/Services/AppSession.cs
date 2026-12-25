namespace SnSPos.Native.Services;

public sealed class AppSession
{
    public ApiClient Api { get; }
    public ApiState State { get; private set; }
    public SettingsData Settings { get; private set; } = new();
    public List<Product> Products { get; private set; } = new();
    public List<Customer> Customers { get; private set; } = new();
    public string AccountEmail { get; set; } = "";
    private int _branchId;

    public int BranchId
    {
        get => _branchId != 0 ? _branchId : (State.User?.BranchId ?? State.Branches.FirstOrDefault()?.Id ?? 1);
        set => _branchId = value;
    }
    public string BranchName => State.Branches.FirstOrDefault((b) => b.Id == BranchId)?.Name ?? Loc.T("الفرع الرئيسي", "Main branch");
    public string Currency => string.IsNullOrWhiteSpace(Settings.Store.Currency) ? "SAR" : Settings.Store.Currency;

    public AppSession(ApiClient api, ApiState state)
    {
        Api = api; State = state;
    }

    public async Task ReloadAsync(bool includeProducts = true)
    {
        var settings = await Api.GetAsync<SettingsResponse>("/api/settings");
        Settings = settings.Settings;
        AccountEmail = settings.Account?.Email ?? "";
        try
        {
            var customers = await Api.GetAsync<CustomersResponse>("/api/customers");
            Customers = customers.Customers;
        }
        catch { Customers = new(); }
        if (includeProducts) await ReloadProductsAsync();
    }

    public async Task ReloadProductsAsync()
    {
        var products = await Api.GetAsync<ProductsResponse>($"/api/products?branch={BranchId}");
        Products = products.Products;
    }

    public string FormatMoney(long halalas) => $"{Loc.Money(halalas)} {Currency}";
}
