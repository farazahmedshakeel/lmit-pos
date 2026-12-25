using System.Text.Json.Serialization;

namespace SnSPos.Native.Services;

public sealed class ApiState
{
    [JsonPropertyName("needsSetup")] public bool NeedsSetup { get; set; }
    [JsonPropertyName("needsEnrolment")] public bool NeedsEnrolment { get; set; }
    [JsonPropertyName("invitedEmail")] public string InvitedEmail { get; set; } = "";
    [JsonPropertyName("needsOnboarding")] public bool NeedsOnboarding { get; set; }
    [JsonPropertyName("authed")] public bool Authed { get; set; }
    [JsonPropertyName("businessCategory")] public string BusinessCategory { get; set; } = "";
    [JsonPropertyName("onlineReadOnly")] public bool OnlineReadOnly { get; set; }
    [JsonPropertyName("features")] public List<string>? Features { get; set; }
    [JsonPropertyName("user")] public UserInfo? User { get; set; }
    [JsonPropertyName("branches")] public List<Branch> Branches { get; set; } = new();
}

public sealed class UserInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("role")] public string Role { get; set; } = "";
    [JsonPropertyName("branchId")] public int? BranchId { get; set; }
    [JsonPropertyName("permissions")] public List<string> Permissions { get; set; } = new();
}

public sealed class Branch
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("phone")] public string Phone { get; set; } = "";
    [JsonPropertyName("address")] public string Address { get; set; } = "";
    [JsonPropertyName("active")] public int Active { get; set; } = 1;
    public string ActiveText => Active != 0 ? Loc.T("نشط", "Active") : Loc.T("مؤرشف", "Archived");
}

public sealed class LoginResult
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("csrf")] public string Csrf { get; set; } = "";
    [JsonPropertyName("employee")] public JsonElementEmployee? Employee { get; set; }
}

public sealed class JsonElementEmployee
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("name")] public string Name { get; set; } = "";
}

public sealed class SettingsResponse
{
    [JsonPropertyName("settings")] public SettingsData Settings { get; set; } = new();
    [JsonPropertyName("branches")] public List<Branch> Branches { get; set; } = new();
    [JsonPropertyName("account")] public AccountInfo? Account { get; set; }
}

public sealed class AccountInfo
{
    [JsonPropertyName("email")] public string Email { get; set; } = "";
}

public sealed class SettingsData
{
    [JsonPropertyName("seller")] public SellerData Seller { get; set; } = new();
    [JsonPropertyName("store")] public StoreData Store { get; set; } = new();
    [JsonPropertyName("receipt")] public ReceiptData Receipt { get; set; } = new();
    [JsonPropertyName("prefix")] public string Prefix { get; set; } = "SNS";
    [JsonPropertyName("alerts")] public AlertsData Alerts { get; set; } = new();
}

public sealed class AlertsData
{
    [JsonPropertyName("low_stock")] public bool LowStock { get; set; } = true;
    [JsonPropertyName("payment_failed")] public bool PaymentFailed { get; set; } = true;
    [JsonPropertyName("printer_failed")] public bool PrinterFailed { get; set; } = true;
    [JsonPropertyName("unusual_discount")] public bool UnusualDiscount { get; set; } = true;
    [JsonPropertyName("excessive_refund")] public bool ExcessiveRefund { get; set; } = true;
    [JsonPropertyName("register_discrepancy")] public bool RegisterDiscrepancy { get; set; } = true;
    [JsonPropertyName("discount_pct")] public double DiscountPct { get; set; } = 15;
    [JsonPropertyName("refund_amount")] public long RefundAmount { get; set; } = 50000;
    [JsonPropertyName("refund_count")] public int RefundCount { get; set; } = 3;
    [JsonPropertyName("cash_diff")] public long CashDiff { get; set; } = 2000;
}

public sealed class SellerData
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("vat")] public string Vat { get; set; } = "";
    [JsonPropertyName("crn")] public string Crn { get; set; } = "";
    [JsonPropertyName("address")] public string Address { get; set; } = "";
    [JsonPropertyName("street")] public string Street { get; set; } = "";
    [JsonPropertyName("building")] public string Building { get; set; } = "";
    [JsonPropertyName("district")] public string District { get; set; } = "";
    [JsonPropertyName("city")] public string City { get; set; } = "";
    [JsonPropertyName("postal")] public string Postal { get; set; } = "";
    [JsonPropertyName("logo")] public string Logo { get; set; } = "";
    [JsonPropertyName("branch_name")] public string BranchName { get; set; } = "";
    [JsonPropertyName("website")] public string Website { get; set; } = "";
}

public sealed class StoreData
{
    [JsonPropertyName("phone")] public string Phone { get; set; } = "";
    [JsonPropertyName("email")] public string Email { get; set; } = "";
    [JsonPropertyName("currency")] public string Currency { get; set; } = "SAR";
    [JsonPropertyName("currency_decimals")] public int CurrencyDecimals { get; set; } = 2;
    [JsonPropertyName("quantity_decimals")] public int QuantityDecimals { get; set; } = 0;
    [JsonPropertyName("vat_rate")] public int VatRate { get; set; } = 15;
    [JsonPropertyName("vat_enabled")] public bool VatEnabled { get; set; } = true;
    [JsonPropertyName("vat_included")] public bool VatIncluded { get; set; } = true;
    [JsonPropertyName("allow_negative")] public bool AllowNegative { get; set; }
    [JsonPropertyName("allow_loss")] public bool AllowLoss { get; set; } = true;
    [JsonPropertyName("show_profit")] public bool ShowProfit { get; set; } = true;
    [JsonPropertyName("offline_enabled")] public bool OfflineEnabled { get; set; } = true;
    [JsonPropertyName("offline_cash_only")] public bool OfflineCashOnly { get; set; } = true;
    [JsonPropertyName("expiry_alert")] public bool ExpiryAlert { get; set; } = true;
    [JsonPropertyName("merge_returns")] public bool MergeReturns { get; set; } = true;
    [JsonPropertyName("credit_sales")] public bool CreditSales { get; set; } = true;
    [JsonPropertyName("receipts_per_sale")] public int ReceiptsPerSale { get; set; } = 1;
}

public sealed class ReceiptData
{
    [JsonPropertyName("header_ar")] public string HeaderAr { get; set; } = "";
    [JsonPropertyName("header_en")] public string HeaderEn { get; set; } = "";
    [JsonPropertyName("footer_ar")] public string FooterAr { get; set; } = "";
    [JsonPropertyName("footer_en")] public string FooterEn { get; set; } = "";
    [JsonPropertyName("width")] public string Width { get; set; } = "80";
    [JsonPropertyName("font")] public string Font { get; set; } = "m";
    [JsonPropertyName("lang")] public string Lang { get; set; } = "ar";
    [JsonPropertyName("layout")] public string Layout { get; set; } = "classic";
    [JsonPropertyName("logo_pos")] public string LogoPos { get; set; } = "center";
    [JsonPropertyName("align")] public string Align { get; set; } = "center";
    [JsonPropertyName("spacing")] public string Spacing { get; set; } = "normal";
    [JsonPropertyName("thank_you_ar")] public string ThankYouAr { get; set; } = "";
    [JsonPropertyName("thank_you_en")] public string ThankYouEn { get; set; } = "";
    [JsonPropertyName("phone")] public string Phone { get; set; } = "";
    [JsonPropertyName("show_logo")] public bool ShowLogo { get; set; } = true;
    [JsonPropertyName("show_hijri")] public bool ShowHijri { get; set; }
    [JsonPropertyName("show_vat_lines")] public bool ShowVatLines { get; set; } = true;
    [JsonPropertyName("show_cashier")] public bool ShowCashier { get; set; } = true;
    [JsonPropertyName("show_customer")] public bool ShowCustomer { get; set; } = true;
    [JsonPropertyName("show_branch")] public bool ShowBranch { get; set; } = true;
    [JsonPropertyName("show_item_sku")] public bool ShowItemSku { get; set; }
    [JsonPropertyName("show_vat_no")] public bool ShowVatNo { get; set; } = true;
    [JsonPropertyName("show_crn")] public bool ShowCrn { get; set; } = true;
    [JsonPropertyName("show_address")] public bool ShowAddress { get; set; } = true;
    [JsonPropertyName("show_phone")] public bool ShowPhone { get; set; } = true;
    [JsonPropertyName("show_email")] public bool ShowEmail { get; set; }
    [JsonPropertyName("vat")] public bool Vat { get; set; } = true;
    [JsonPropertyName("show_payment")] public bool ShowPayment { get; set; } = true;
    [JsonPropertyName("show_barcode")] public bool ShowBarcode { get; set; }
    [JsonPropertyName("auto_print")] public bool AutoPrint { get; set; } = true;
}

public sealed class Product
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("name_ar")] public string NameAr { get; set; } = "";
    [JsonPropertyName("name_en")] public string NameEn { get; set; } = "";
    [JsonPropertyName("category")] public string Category { get; set; } = "";
    [JsonPropertyName("barcode")] public string Barcode { get; set; } = "";
    [JsonPropertyName("sku")] public string Sku { get; set; } = "";
    [JsonPropertyName("unit")] public string Unit { get; set; } = "";
    [JsonPropertyName("price")] public long Price { get; set; }
    [JsonPropertyName("cost")] public long Cost { get; set; }
    [JsonPropertyName("wholesale")] public long Wholesale { get; set; }
    [JsonPropertyName("stock")] public double Stock { get; set; }
    [JsonPropertyName("low_stock")] public double LowStock { get; set; }
    [JsonPropertyName("expiry")] public string Expiry { get; set; } = "";
    [JsonPropertyName("stop_sale")] public int StopSale { get; set; }
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("description")] public string Description { get; set; } = "";
    [JsonPropertyName("variant_label")] public string VariantLabel { get; set; } = "";
    [JsonPropertyName("discount")] public int Discount { get; set; }
    [JsonPropertyName("tax")] public int Tax { get; set; } = 15;
    [JsonPropertyName("active")] public int Active { get; set; } = 1;
    [JsonPropertyName("supplier_id")] public int? SupplierId { get; set; }
    public string DisplayName => Loc.IsArabic ? (string.IsNullOrWhiteSpace(NameAr) ? NameEn : NameAr) : (string.IsNullOrWhiteSpace(NameEn) ? NameAr : NameEn);
    public bool OnSale => Active != 0 && StopSale == 0;
    public string StockText => Loc.Qty(Stock);
    public string PriceText => Loc.Money(Price);
    public string CategoryText => Category;
}

public sealed class ProductsResponse
{
    [JsonPropertyName("products")] public List<Product> Products { get; set; } = new();
    [JsonPropertyName("truncated")] public bool Truncated { get; set; }
}

public sealed class Customer
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("phone")] public string Phone { get; set; } = "";
    [JsonPropertyName("email")] public string Email { get; set; } = "";
    [JsonPropertyName("address")] public string Address { get; set; } = "";
    [JsonPropertyName("tax_no")] public string TaxNo { get; set; } = "";
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("balance")] public long Balance { get; set; }
    [JsonPropertyName("credit_limit")] public long CreditLimit { get; set; }
    [JsonPropertyName("active")] public int Active { get; set; } = 1;
}

public sealed class CustomersResponse
{
    [JsonPropertyName("customers")] public List<Customer> Customers { get; set; } = new();
}

public sealed class Sale
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("number")] public string Number { get; set; } = "";
    [JsonPropertyName("ts")] public long Ts { get; set; }
    [JsonPropertyName("total")] public long Total { get; set; }
    [JsonPropertyName("payment")] public string Payment { get; set; } = "";
    [JsonPropertyName("cashier")] public string Cashier { get; set; } = "";
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("refunded")] public long Refunded { get; set; }
    [JsonPropertyName("gross")] public long Gross { get; set; }
    [JsonPropertyName("discount")] public long Discount { get; set; }
    [JsonPropertyName("vat")] public long Vat { get; set; }
    [JsonPropertyName("net")] public long Net { get; set; }
    [JsonPropertyName("paid")] public long Paid { get; set; }
    [JsonPropertyName("change_due")] public long ChangeDue { get; set; }
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("qr")] public string Qr { get; set; } = "";
    [JsonPropertyName("kind")] public string Kind { get; set; } = "sale";
    [JsonPropertyName("hijri")] public string Hijri { get; set; } = "";
    public string TotalText => Loc.Money(Total);
    public string WhenText => Loc.When(Ts);
    public string StatusText => Status == "voided" ? Loc.T("ملغاة", "Voided")
        : (Refunded > 0 ? (Refunded >= Total ? Loc.T("مرتجعة", "Refunded") : Loc.T("مرتجعة جزئياً", "Partly refunded")) : Loc.T("مكتملة", "Completed"));
    public string PaymentText => Payment switch
    {
        "cash" => Loc.T("نقداً", "Cash"),
        "card" => Loc.T("بطاقة", "Card"),
        "mada" => "mada",
        "transfer" => Loc.T("تحويل", "Transfer"),
        "credit" => Loc.T("آجل", "Credit"),
        "split" => Loc.T("مقسم", "Split"),
        _ => Payment,
    };
}

public sealed class SaleItem
{
    [JsonPropertyName("product_id")] public int? ProductId { get; set; }
    [JsonPropertyName("name_ar")] public string NameAr { get; set; } = "";
    [JsonPropertyName("name_en")] public string NameEn { get; set; } = "";
    [JsonPropertyName("qty")] public double Qty { get; set; }
    [JsonPropertyName("price")] public long Price { get; set; }
    [JsonPropertyName("line_total")] public long LineTotal { get; set; }
    [JsonPropertyName("line_vat")] public long LineVat { get; set; }
    [JsonPropertyName("line_net")] public long LineNet { get; set; }
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    public string DisplayName => Loc.IsArabic ? (string.IsNullOrWhiteSpace(NameAr) ? NameEn : NameAr) : (string.IsNullOrWhiteSpace(NameEn) ? NameAr : NameEn);
    public string QtyText => Loc.Qty(Qty);
    public string PriceText => Loc.Money(Price);
    public string TotalText => Loc.Money(LineTotal);
}

public sealed class SalePayment
{
    [JsonPropertyName("method")] public string Method { get; set; } = "";
    [JsonPropertyName("amount")] public long Amount { get; set; }
    public string AmountText => Loc.Money(Amount);
}

public sealed class SaleDetailResponse
{
    [JsonPropertyName("sale")] public Sale Sale { get; set; } = new();
    [JsonPropertyName("items")] public List<SaleItem> Items { get; set; } = new();
    [JsonPropertyName("payments")] public List<SalePayment> Payments { get; set; } = new();
    [JsonPropertyName("customer")] public Customer? Customer { get; set; }
    [JsonPropertyName("refunded")] public long Refunded { get; set; }
    [JsonPropertyName("change")] public long Change { get; set; }
}

public sealed class SalesResponse
{
    [JsonPropertyName("sales")] public List<Sale> Sales { get; set; } = new();
}

public sealed class DashboardTotals
{
    [JsonPropertyName("count")] public long Count { get; set; }
    [JsonPropertyName("gross")] public long Gross { get; set; }
    [JsonPropertyName("discount")] public long Discount { get; set; }
    [JsonPropertyName("total")] public long Total { get; set; }
    [JsonPropertyName("net")] public long Net { get; set; }
    [JsonPropertyName("vat")] public long Vat { get; set; }
    [JsonPropertyName("cash")] public long Cash { get; set; }
    [JsonPropertyName("card")] public long Card { get; set; }
    [JsonPropertyName("returns")] public long Returns { get; set; }
    [JsonPropertyName("expenses")] public long Expenses { get; set; }
    [JsonPropertyName("netSales")] public long NetSales { get; set; }
    [JsonPropertyName("profit")] public long Profit { get; set; }
}

public sealed class TopItem
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("qty")] public double Qty { get; set; }
    [JsonPropertyName("total")] public long Total { get; set; }
    public string QtyText => Loc.Qty(Qty);
    public string TotalText => Loc.Money(Total);
}

public sealed class LowStockItem
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("name_ar")] public string NameAr { get; set; } = "";
    [JsonPropertyName("name_en")] public string NameEn { get; set; } = "";
    [JsonPropertyName("stock")] public double Stock { get; set; }
    [JsonPropertyName("low_stock")] public double LowStock { get; set; }
    public string DisplayName => Loc.IsArabic ? (string.IsNullOrWhiteSpace(NameAr) ? NameEn : NameAr) : (string.IsNullOrWhiteSpace(NameEn) ? NameAr : NameEn);
    public string StockText => Loc.Qty(Stock);
}

public sealed class DayTotal
{
    [JsonPropertyName("date")] public string Date { get; set; } = "";
    [JsonPropertyName("count")] public long Count { get; set; }
    [JsonPropertyName("total")] public long Total { get; set; }
    public string TotalText => Loc.Money(Total);
}

public sealed class DashboardResponse
{
    [JsonPropertyName("totals")] public DashboardTotals Totals { get; set; } = new();
    [JsonPropertyName("top")] public List<TopItem> Top { get; set; } = new();
    [JsonPropertyName("recent")] public List<Sale> Recent { get; set; } = new();
    [JsonPropertyName("lowStock")] public List<LowStockItem> LowStock { get; set; } = new();
    [JsonPropertyName("days")] public List<DayTotal> Days { get; set; } = new();
}

public sealed class ReportTotals
{
    [JsonPropertyName("count")] public long Count { get; set; }
    [JsonPropertyName("gross")] public long Gross { get; set; }
    [JsonPropertyName("discount")] public long Discount { get; set; }
    [JsonPropertyName("total")] public long Total { get; set; }
    [JsonPropertyName("net")] public long Net { get; set; }
    [JsonPropertyName("vat")] public long Vat { get; set; }
    [JsonPropertyName("returns")] public long Returns { get; set; }
    [JsonPropertyName("netAfterReturns")] public long NetAfterReturns { get; set; }
}

public sealed class ReportResponse
{
    [JsonPropertyName("totals")] public ReportTotals Totals { get; set; } = new();
    [JsonPropertyName("byPayment")] public Dictionary<string, long> ByPayment { get; set; } = new();
    [JsonPropertyName("top")] public List<TopItem> Top { get; set; } = new();
}

public sealed class CloudStatus
{
    [JsonPropertyName("connected")] public bool Connected { get; set; }
    [JsonPropertyName("url")] public string Url { get; set; } = "";
    [JsonPropertyName("email")] public string Email { get; set; } = "";
    [JsonPropertyName("error")] public string Error { get; set; } = "";
    [JsonPropertyName("hasData")] public bool HasData { get; set; }
    [JsonPropertyName("storeName")] public string StoreName { get; set; } = "";
    [JsonPropertyName("machineName")] public string MachineName { get; set; } = "";
}

public sealed class BackupFile
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("size")] public long Size { get; set; }
    [JsonPropertyName("createdAt")] public long CreatedAt { get; set; }
}

public sealed class BackupResult
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("backup")] public BackupFile? Backup { get; set; }
    [JsonPropertyName("folder")] public string Folder { get; set; } = "";
    [JsonPropertyName("message")] public string Message { get; set; } = "";
}

public sealed class CartLine
{
    public Product Product { get; init; } = null!;
    public string Name => Product.DisplayName;
    public double Qty { get; set; } = 1;
    public long? PriceOverride { get; set; }
    public string Note { get; set; } = "";
    public long Price => PriceOverride ?? Product.Price;
    public int Discount => Product.Discount;
    public int Tax => Product.Tax;
    public long UnitNet => (long)Math.Round(Price * (100.0 - Discount) / 100.0, MidpointRounding.AwayFromZero);
    public long LineTotal => (long)Math.Round(UnitNet * Qty, MidpointRounding.AwayFromZero);
    public string QtyText { get => Loc.Qty(Qty); set { if (double.TryParse(value, out var q) && q > 0) Qty = Math.Min(999, Math.Round(q * 1000) / 1000); } }
    public string PriceText => Loc.Money(Price) + (PriceOverride.HasValue ? " *" : "");
    public string TotalText => Loc.Money(LineTotal);
    public string NoteText => Note;
}

// ---------- Parties, purchases, expenses ----------
public sealed class Supplier
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("phone")] public string Phone { get; set; } = "";
    [JsonPropertyName("email")] public string Email { get; set; } = "";
    [JsonPropertyName("address")] public string Address { get; set; } = "";
    [JsonPropertyName("tax_no")] public string TaxNo { get; set; } = "";
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("balance")] public long Balance { get; set; }
    [JsonPropertyName("active")] public int Active { get; set; } = 1;
}

public sealed class SuppliersResponse
{
    [JsonPropertyName("suppliers")] public List<Supplier> Suppliers { get; set; } = new();
}

public sealed class Purchase
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("number")] public string Number { get; set; } = "";
    [JsonPropertyName("supplier_id")] public int? SupplierId { get; set; }
    [JsonPropertyName("ts")] public long Ts { get; set; }
    [JsonPropertyName("total")] public long Total { get; set; }
    [JsonPropertyName("vat")] public long Vat { get; set; }
    [JsonPropertyName("net")] public long Net { get; set; }
    [JsonPropertyName("paid")] public long Paid { get; set; }
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("employee")] public string Employee { get; set; } = "";
    public string SupplierName { get; set; } = "-";
    public string WhenText => Loc.When(Ts);
    public string TotalText => Loc.Money(Total);
    public string PaidText => Loc.Money(Paid);
    public string StatusText => Total > 0 && Paid >= Total ? Loc.T("مدفوعة", "Paid")
        : (Paid > 0 ? Loc.T("جزئية", "Partial") : Loc.T("غير مدفوعة", "Unpaid"));
}

public sealed class PurchaseItem
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("product_id")] public int? ProductId { get; set; }
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("qty")] public int Qty { get; set; }
    [JsonPropertyName("cost")] public long Cost { get; set; }
    [JsonPropertyName("line_total")] public long LineTotal { get; set; }
    public string QtyText => Qty.ToString();
    public string CostText => Loc.Money(Cost);
    public string TotalText => Loc.Money(LineTotal);
}

public sealed class PurchasePayment
{
    [JsonPropertyName("ts")] public long Ts { get; set; }
    [JsonPropertyName("amount")] public long Amount { get; set; }
    [JsonPropertyName("method")] public string Method { get; set; } = "";
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    public string WhenText => Loc.When(Ts);
    public string AmountText => Loc.Money(Amount);
    public string MethodText => UiLabels.Pay(Method);
}

public sealed class PurchasesResponse
{
    [JsonPropertyName("purchases")] public List<Purchase> Purchases { get; set; } = new();
}

public sealed class PurchaseDetailResponse
{
    [JsonPropertyName("purchase")] public Purchase Purchase { get; set; } = new();
    [JsonPropertyName("items")] public List<PurchaseItem> Items { get; set; } = new();
    [JsonPropertyName("payments")] public List<PurchasePayment> Payments { get; set; } = new();
}

public sealed class Expense
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("ts")] public long Ts { get; set; }
    [JsonPropertyName("category")] public string Category { get; set; } = "";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("amount")] public long Amount { get; set; }
    [JsonPropertyName("payment")] public string Payment { get; set; } = "";
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("employee")] public string Employee { get; set; } = "";
    public string WhenText => Loc.When(Ts);
    public string AmountText => Loc.Money(Amount);
    public string PaymentText => UiLabels.Pay(Payment);
}

public sealed class ExpensesResponse
{
    [JsonPropertyName("expenses")] public List<Expense> Expenses { get; set; } = new();
}

public sealed class AssetItem
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("kind")] public string Kind { get; set; } = "movable";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("category")] public string Category { get; set; } = "";
    [JsonPropertyName("branch_id")] public int BranchId { get; set; }
    [JsonPropertyName("serial")] public string Serial { get; set; } = "";
    [JsonPropertyName("location")] public string Location { get; set; } = "";
    [JsonPropertyName("purchase_date")] public string PurchaseDate { get; set; } = "";
    [JsonPropertyName("cost")] public long Cost { get; set; }
    [JsonPropertyName("current_value")] public long CurrentValue { get; set; }
    [JsonPropertyName("status")] public string Status { get; set; } = "in_use";
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    public string KindText => Kind == "immovable" ? Loc.T("ثابت", "Immovable") : Loc.T("متحرك", "Movable");
    public string ValueText => Loc.Money(CurrentValue);
    public string CostText => Loc.Money(Cost);
    public string StatusText => Status switch
    {
        "maintenance" => Loc.T("صيانة", "Maintenance"),
        "retired" => Loc.T("مستبعد", "Retired"),
        "sold" => Loc.T("مباع", "Sold"),
        _ => Loc.T("قيد الاستخدام", "In use"),
    };
}

public sealed class AssetsTotals
{
    [JsonPropertyName("movable")] public long Movable { get; set; }
    [JsonPropertyName("immovable")] public long Immovable { get; set; }
    [JsonPropertyName("count")] public int Count { get; set; }
}

public sealed class AssetsResponse
{
    [JsonPropertyName("assets")] public List<AssetItem> Assets { get; set; } = new();
    [JsonPropertyName("totals")] public AssetsTotals Totals { get; set; } = new();
}

public sealed class AssetResponse
{
    [JsonPropertyName("asset")] public AssetItem? Asset { get; set; }
}

// ---------- Cash register ----------
public sealed class CashMove
{
    [JsonPropertyName("ts")] public long Ts { get; set; }
    [JsonPropertyName("kind")] public string Kind { get; set; } = "";
    [JsonPropertyName("reason")] public string Reason { get; set; } = "";
    [JsonPropertyName("amount")] public long Amount { get; set; }
    public string WhenText => Loc.When(Ts);
    public string AmountText => Loc.Money(Amount);
}

public sealed class CashHandover
{
    [JsonPropertyName("ts")] public long Ts { get; set; }
    [JsonPropertyName("from_employee")] public string FromEmployee { get; set; } = "";
    [JsonPropertyName("to_employee")] public string ToEmployee { get; set; } = "";
    [JsonPropertyName("expected")] public long Expected { get; set; }
    [JsonPropertyName("counted")] public long Counted { get; set; }
    [JsonPropertyName("difference")] public long Difference { get; set; }
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    public string WhenText => Loc.When(Ts);
    public string ExpectedText => Loc.Money(Expected);
    public string CountedText => Loc.Money(Counted);
    public string DifferenceText => Loc.Money(Difference);
}

public sealed class CashSession
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("register")] public string Register { get; set; } = "main";
    [JsonPropertyName("branch_id")] public int BranchId { get; set; }
    [JsonPropertyName("employee")] public string Employee { get; set; } = "";
    [JsonPropertyName("opened_at")] public long OpenedAt { get; set; }
    [JsonPropertyName("closed_at")] public long? ClosedAt { get; set; }
    [JsonPropertyName("status")] public string Status { get; set; } = "open";
    [JsonPropertyName("opening")] public long Opening { get; set; }
    [JsonPropertyName("total")] public long Total { get; set; }
    [JsonPropertyName("vat")] public long Vat { get; set; }
    [JsonPropertyName("net")] public long Net { get; set; }
    [JsonPropertyName("discount")] public long Discount { get; set; }
    [JsonPropertyName("gross")] public long Gross { get; set; }
    [JsonPropertyName("cashSales")] public long CashSales { get; set; }
    [JsonPropertyName("cardSales")] public long CardSales { get; set; }
    [JsonPropertyName("otherSales")] public long OtherSales { get; set; }
    [JsonPropertyName("expenses")] public long Expenses { get; set; }
    [JsonPropertyName("cashRefunds")] public long CashRefunds { get; set; }
    [JsonPropertyName("returnsTotal")] public long ReturnsTotal { get; set; }
    [JsonPropertyName("expectedCash")] public long ExpectedCash { get; set; }
    [JsonPropertyName("expected")] public long? Expected { get; set; }
    [JsonPropertyName("counted")] public long? Counted { get; set; }
    [JsonPropertyName("difference")] public long? Difference { get; set; }
    [JsonPropertyName("salesCount")] public int SalesCount { get; set; }
    [JsonPropertyName("note")] public string Note { get; set; } = "";
    [JsonPropertyName("moves")] public List<CashMove> Moves { get; set; } = new();
    public long ExpectedValue => Expected ?? ExpectedCash;
    public long CountedValue => Counted ?? 0;
    public long DifferenceValue => Difference ?? 0;
    public string RegisterText => Register;
    public string EmployeeText => Employee;
    public string OpenedText => Loc.When(OpenedAt);
    public string ClosedText => ClosedAt is long ts ? Loc.When(ts) : "";
    public string ExpectedText => Loc.Money(ExpectedValue);
    public string CountedText => Loc.Money(CountedValue);
    public string DifferenceText => Loc.Money(DifferenceValue);
    public string OpeningText => Loc.Money(Opening);
    public string CashSalesText => Loc.Money(CashSales);
    public string CardSalesText => Loc.Money(CardSales);
    public string ExpensesText => Loc.Money(Expenses);
    public string CashRefundsText => Loc.Money(CashRefunds);
    public string ExpectedCashText => Loc.Money(ExpectedCash);
    public string TotalText => Loc.Money(Total);
    public string VatText => Loc.Money(Vat);
}

public sealed class CashResponse
{
    [JsonPropertyName("session")] public CashSession? Session { get; set; }
    [JsonPropertyName("recent")] public List<CashSession> Recent { get; set; } = new();
    [JsonPropertyName("handovers")] public List<CashHandover> Handovers { get; set; } = new();
}

// ---------- Held invoices ----------
public sealed class HeldItem
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("ts")] public long Ts { get; set; }
    [JsonPropertyName("employee")] public string Employee { get; set; } = "";
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("payload")] public string Payload { get; set; } = "";
    public string Summary => $"#{Id} · {Label}";
    public string Detail => $"{Employee} · {Loc.When(Ts)}";
}

public sealed class HeldResponse
{
    [JsonPropertyName("held")] public List<HeldItem> Held { get; set; } = new();
}

// ---------- ZATCA ----------
public sealed class ZatcaEgs
{
    [JsonPropertyName("vat")] public string Vat { get; set; } = "";
    [JsonPropertyName("serial")] public string Serial { get; set; } = "";
    [JsonPropertyName("commonName")] public string CommonName { get; set; } = "";
    [JsonPropertyName("orgUnit")] public string OrgUnit { get; set; } = "";
    [JsonPropertyName("location")] public string Location { get; set; } = "";
    [JsonPropertyName("industry")] public string Industry { get; set; } = "";
}

public sealed class ZatcaCompliance
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("label")] public string Label { get; set; } = "";
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("messages")] public List<string>? Messages { get; set; }
}

public sealed class ZatcaCert
{
    [JsonPropertyName("notAfter")] public string NotAfter { get; set; } = "";
}

public sealed class ZatcaStatus
{
    [JsonPropertyName("step")] public string Step { get; set; } = "idle";
    [JsonPropertyName("env")] public string Env { get; set; } = "sandbox";
    [JsonPropertyName("egs")] public ZatcaEgs Egs { get; set; } = new();
    [JsonPropertyName("envOtpHint")] public string EnvOtpHint { get; set; } = "";
    [JsonPropertyName("compliance")] public List<ZatcaCompliance>? Compliance { get; set; }
    [JsonPropertyName("icv")] public long Icv { get; set; }
    [JsonPropertyName("pending")] public int Pending { get; set; }
    [JsonPropertyName("pcsid")] public ZatcaCert? Pcsid { get; set; }
}

public sealed class ZatcaResponse
{
    [JsonPropertyName("ok")] public bool Ok { get; set; } = true;
    [JsonPropertyName("error")] public string Error { get; set; } = "";
    [JsonPropertyName("zatca")] public ZatcaStatus? Zatca { get; set; }
}

// ---------- Printers and print jobs ----------
public sealed class PrinterInfo
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("transport")] public string Transport { get; set; } = "agent";
    [JsonPropertyName("host")] public string Host { get; set; } = "";
    [JsonPropertyName("port")] public int Port { get; set; }
    [JsonPropertyName("manufacturer")] public string Manufacturer { get; set; } = "";
    [JsonPropertyName("model")] public string Model { get; set; } = "";
    [JsonPropertyName("branch_id")] public int BranchId { get; set; } = 1;
    [JsonPropertyName("terminal")] public string Terminal { get; set; } = "";
    [JsonPropertyName("paper_width")] public string PaperWidth { get; set; } = "80";
    [JsonPropertyName("copies")] public int Copies { get; set; } = 1;
    [JsonPropertyName("autocut")] public bool Autocut { get; set; } = true;
    [JsonPropertyName("encoding")] public string Encoding { get; set; } = "cp1256";
    [JsonPropertyName("arabic")] public bool Arabic { get; set; } = true;
    [JsonPropertyName("drawer")] public bool Drawer { get; set; }
    [JsonPropertyName("is_default")] public bool IsDefault { get; set; }
    [JsonPropertyName("enabled")] public bool Enabled { get; set; } = true;
    [JsonPropertyName("last_status")] public string LastStatus { get; set; } = "";
    [JsonPropertyName("last_error")] public string LastError { get; set; } = "";
    [JsonPropertyName("last_ok_at")] public long? LastOkAt { get; set; }
    public string TransportText => Transport switch
    {
        "agent" => Loc.T("وكيل Windows (ESC/POS)", "Windows agent (ESC/POS)"),
        "epson_epos" => "Epson ePOS-Print",
        "star_webprnt" => "Star WebPRNT",
        "browser" => Loc.T("المتصفح / نافذة النظام", "Browser / system dialog"),
        _ => Transport,
    };
    public string AddressText => Transport == "browser" ? "Browser" : $"{Host}{(Port > 0 ? ":" + Port : "")}";
    public string StatusText => !Enabled ? Loc.T("معطلة", "Disabled")
        : LastStatus == "online" ? Loc.T("متصل", "Online")
        : LastStatus == "offline" ? Loc.T("غير متصل", "Offline")
        : Loc.T("لم يُختبر", "Not tested");
    public string LastOkText => LastOkAt is long ts ? Loc.T("آخر اختبار: ", "Last OK: ") + Loc.When(ts) : Loc.T("لم يُختبر", "Never tested");
}

public sealed class PrintersResponse
{
    [JsonPropertyName("printers")] public List<PrinterInfo> Printers { get; set; } = new();
}

public sealed class PrinterResponse
{
    [JsonPropertyName("printer")] public PrinterInfo? Printer { get; set; }
}

public sealed class PrintJobInfo
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("job_id")] public string JobId { get; set; } = "";
    [JsonPropertyName("ts")] public long Ts { get; set; }
    [JsonPropertyName("type")] public string Type { get; set; } = "";
    [JsonPropertyName("printer_id")] public int PrinterId { get; set; }
    [JsonPropertyName("printer_name")] public string PrinterName { get; set; } = "";
    [JsonPropertyName("sale_id")] public int? SaleId { get; set; }
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("attempts")] public int Attempts { get; set; }
    [JsonPropertyName("error")] public string Error { get; set; } = "";
    [JsonPropertyName("created_by")] public string CreatedBy { get; set; } = "";
    [JsonPropertyName("completed_at")] public long? CompletedAt { get; set; }
    public string WhenText => Loc.When(Ts);
    public string TypeText => Type switch
    {
        "receipt" => Loc.T("فاتورة", "Receipt"),
        "duplicate" => Loc.T("نسخة", "Duplicate"),
        "refund" => Loc.T("مرتجع", "Refund"),
        "register_report" => Loc.T("تقرير صندوق", "Register report"),
        "kitchen_ticket" => Loc.T("تذكرة مطبخ", "Kitchen ticket"),
        "label" => Loc.T("ملصق", "Label"),
        "test" => Loc.T("اختبار", "Test"),
        _ => Type,
    };
    public string StatusText => Status switch
    {
        "pending" => Loc.T("بانتظار", "Pending"),
        "processing" => Loc.T("قيد الإرسال", "Processing"),
        "completed" => Loc.T("تمت", "Completed"),
        "failed" => Loc.T("فشلت", "Failed"),
        _ => Status,
    };
}

public sealed class PrintJobsResponse
{
    [JsonPropertyName("jobs")] public List<PrintJobInfo> Jobs { get; set; } = new();
}

public static class UiLabels
{
    public static string Pay(string method) => method switch
    {
        "cash" => Loc.T("نقداً", "Cash"),
        "card" => Loc.T("بطاقة", "Card"),
        "mada" => "mada",
        "transfer" => Loc.T("تحويل", "Transfer"),
        "credit" => Loc.T("آجل", "On account"),
        "split" => Loc.T("مقسم", "Split"),
        "account" => Loc.T("على الحساب", "On account"),
        "other" => Loc.T("أخرى", "Other"),
        _ => string.IsNullOrWhiteSpace(method) ? Loc.T("أخرى", "Other") : method,
    };
}
