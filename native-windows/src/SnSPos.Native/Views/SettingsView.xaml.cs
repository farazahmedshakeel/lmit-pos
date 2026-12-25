using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Media;
using Microsoft.Win32;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class SettingsView : UserControl
{
    private sealed class TaxRow
    {
        public string Day { get; init; } = "";
        public string NetText { get; init; } = "";
        public string VatText { get; init; } = "";
        public string TotalText { get; init; } = "";
        public string RefundsText { get; init; } = "";
    }

    private readonly AppSession _session;
    private readonly Func<Task> _reloadApp;
    private List<string> _taxHeaders = new();
    private List<string[]> _taxRows = new();
    private string[]? _taxTotals;
    private DateTime _taxFrom;
    private DateTime _taxTo;

    private ZatcaStatus? _zatca;
    private string _zatcaError = "";
    private bool _zatcaBusy;
    private bool _zatcaLoaded;
    private bool _filling;
    private bool _previewWired;

    private Window? Owner => Window.GetWindow(this);
    private bool IsOwner => string.Equals(_session.State.User?.Role, "owner", StringComparison.OrdinalIgnoreCase);
    private bool CanManage => IsOwner || (_session.State.User?.Permissions.Contains("settings.manage") ?? false);
    private bool HasZatcaFeature => _session.State.Features?.Contains("zatca") == true;

    public SettingsView(AppSession session, Func<Task> reloadApp)
    {
        InitializeComponent();
        _session = session;
        _reloadApp = reloadApp;
        FlowDirection = Loc.Direction;

        StoreTitle.Text = Loc.T("بيانات المتجر", "Store details");
        NameLabel.Text = Loc.T("اسم المتجر", "Store name");
        VatLabel.Text = Loc.T("الرقم الضريبي", "VAT number");
        CrnLabel.Text = Loc.T("السجل التجاري", "Commercial registration");
        BranchNameLabel.Text = Loc.T("اسم الفرع", "Branch name");
        WebsiteLabel.Text = Loc.T("الموقع الإلكتروني", "Website");
        AddressLabel.Text = Loc.T("العنوان", "Address");
        PhoneLabel.Text = Loc.T("الهاتف", "Phone");
        CurrencyLabel.Text = Loc.T("العملة", "Currency");
        StreetLabel.Text = Loc.T("الشارع", "Street");
        BuildingLabel.Text = Loc.T("رقم المبنى", "Building no.");
        DistrictLabel.Text = Loc.T("الحي", "District");
        CityLabel.Text = Loc.T("المدينة", "City");
        PostalLabel.Text = Loc.T("الرمز البريدي", "Postal code");
        LogoLabel.Text = Loc.T("شعار المتجر", "Store logo");
        LogoPickButton.Content = Loc.T("اختيار صورة", "Choose image");
        PrefixLabel.Text = Loc.T("بادئة رقم الفاتورة", "Invoice prefix");
        StoreBehaviorTitle.Text = Loc.T("سلوك المتجر", "Store behavior");
        VatEnabledBox.Content = Loc.T("تفعيل الضريبة", "VAT enabled");
        VatIncludedBox.Content = Loc.T("الأسعار تشمل الضريبة", "Prices include VAT");
        AllowNegativeBox.Content = Loc.T("السماح بالمخزون السالب", "Allow negative stock");
        ExpiryAlertBox.Content = Loc.T("تنبيه الصلاحية", "Expiry alerts");
        AllowLossBox.Content = Loc.T("السماح بالخسارة", "Allow loss");
        ShowProfitBox.Content = Loc.T("إظهار الربح", "Show profit");
        MergeReturnsBox.Content = Loc.T("دمج المرتجعات", "Merge returns");
        OfflineEnabledBox.Content = Loc.T("العمل دون إنترنت", "Offline mode");
        OfflineCashOnlyBox.Content = Loc.T("النقد فقط دون إنترنت", "Offline cash only");
        CreditSalesBox.Content = Loc.T("البيع الآجل", "Credit sales");
        CurrencyDecimalsLabel.Text = Loc.T("كسور العملة", "Currency decimals");
        QuantityDecimalsLabel.Text = Loc.T("كسور الكمية", "Quantity decimals");
        VatRateLabel.Text = Loc.T("نسبة الضريبة %", "VAT rate %");
        ReceiptsPerSaleLabel.Text = Loc.T("نسخ الإيصال", "Receipt copies");
        SaveStoreButton.Content = Loc.T("حفظ بيانات المتجر", "Save store details");

        ReceiptTitle.Text = Loc.T("تصميم الإيصال", "Receipt design");
        HeaderArLabel.Text = Loc.T("ترويسة الإيصال بالعربية", "Receipt header in Arabic");
        FooterArLabel.Text = Loc.T("تذييل الإيصال بالعربية", "Receipt footer in Arabic");
        ThankYouArLabel.Text = Loc.T("رسالة الشكر بالعربية", "Thank-you message in Arabic");
        HeaderEnLabel.Text = Loc.T("ترويسة الإيصال بالإنجليزية", "Receipt header in English");
        FooterEnLabel.Text = Loc.T("تذييل الإيصال بالإنجليزية", "Receipt footer in English");
        ThankYouEnLabel.Text = Loc.T("رسالة الشكر بالإنجليزية", "Thank-you message in English");
        WidthLabel.Text = Loc.T("عرض الورق", "Paper width");
        FontLabel.Text = Loc.T("الخط", "Font");
        ReceiptLangLabel.Text = Loc.T("لغة الإيصال", "Receipt language");
        LayoutLabel.Text = Loc.T("التصميم", "Layout");
        LogoPosLabel.Text = Loc.T("موضع الشعار", "Logo position");
        AlignLabel.Text = Loc.T("المحاذاة", "Alignment");
        SpacingLabel.Text = Loc.T("التباعد", "Spacing");
        ReceiptPhoneLabel.Text = Loc.T("هاتف الإيصال", "Receipt phone");
        AutoPrintBox.Content = Loc.T("طباعة الإيصال بعد كل عملية بيع", "Print receipt after each sale");
        ShowLogoBox.Content = Loc.T("إظهار الشعار", "Show logo");
        ShowHijriBox.Content = Loc.T("إظهار التاريخ الهجري", "Show Hijri date");
        VatLinesBox.Content = Loc.T("إظهار تفاصيل الضريبة", "Show VAT lines");
        ShowCashierBox.Content = Loc.T("إظهار الكاشير", "Show cashier");
        ShowCustomerBox.Content = Loc.T("إظهار العميل", "Show customer");
        ShowBranchBox.Content = Loc.T("إظهار الفرع", "Show branch");
        ShowItemSkuBox.Content = Loc.T("إظهار رمز الصنف", "Show item SKU");
        ShowVatNoBox.Content = Loc.T("إظهار الرقم الضريبي", "Show VAT number");
        ShowCrnBox.Content = Loc.T("إظهار السجل التجاري", "Show CRN");
        ShowAddressBox.Content = Loc.T("إظهار العنوان", "Show address");
        ShowPhoneBox.Content = Loc.T("إظهار الهاتف", "Show phone");
        ShowEmailBox.Content = Loc.T("إظهار البريد", "Show email");
        ShowPaymentBox.Content = Loc.T("إظهار طريقة الدفع", "Show payment");
        ShowBarcodeBox.Content = Loc.T("إظهار الباركود", "Show barcode");
        SaveReceiptButton.Content = Loc.T("حفظ تصميم الإيصال", "Save receipt design");
        TestPrintButton.Content = Loc.T("طباعة إيصال تجريبي", "Test print");
        ReceiptPreviewButton.Content = Loc.T("معاينة الإيصال", "Preview receipt");
        LivePreviewTitle.Text = Loc.T("المعاينة المباشرة", "Live preview");
        LivePreviewHint.Text = Loc.T("تتحدث تلقائياً مع كل تغيير", "Updates as you edit the template");

        PrintersTitle.Text = Loc.T("الأجهزة والطابعات", "Devices and printers");
        PrintersHint.Text = Loc.T("اختر طابعة Windows للإيصالات، واضبط معاينات الطباعة، وأدر طابعات الشبكة ووكيل الطباعة وسجل الطباعة.", "Choose the Windows receipt printer, set the print previews, and manage network printers, the print agent and print history.");
        ReceiptPreviewBox.Content = Loc.T("معاينة إيصال العميل قبل الطباعة", "Customer receipt preview before printing");
        LabelPreviewBox.Content = Loc.T("معاينة ملصقات المنتجات قبل الطباعة", "Label print preview before printing");
        ReportPreviewBox.Content = Loc.T("معاينة التقارير قبل الطباعة", "Report print preview before printing");
        ManagePrintersButton.Content = Loc.T("إدارة الطابعات", "Manage printers");
        ManageAlertsButton.Content = Loc.T("التنبيهات التشغيلية", "Operational alerts");
        PrintersCard.Visibility = CanManage ? Visibility.Visible : Visibility.Collapsed;

        AutomationTitle.Text = Loc.T("مركز أتمتة الأعمال", "Business Automation Center");
        AutomationHint.Text = Loc.T("تحكم في التنبيهات والتقارير التلقائية وحدود التنبيهات التشغيلية.", "Control automatic alerts and reports and the operational alert thresholds.");
        OpenAutomationButton.Content = Loc.T("فتح مركز الأتمتة", "Open Automation Center");
        AutomationCard.Visibility = CanManage ? Visibility.Visible : Visibility.Collapsed;

        TaxTitle.Text = Loc.T("الإقرار الضريبي", "VAT return");
        TaxHint.Text = Loc.T("احسب صافي المبيعات والضريبة المستحقة لفترة، ثم اطبع الإقرار أو صدّره CSV.", "Calculate taxable sales and VAT due for a period, then print the return or export CSV.");
        TaxQuickLabel.Text = Loc.T("فترة سريعة", "Quick period");
        TaxFromLabel.Text = Loc.T("من", "From");
        TaxToLabel.Text = Loc.T("إلى", "To");
        (TaxQuickBox.Items[0] as ComboBoxItem)!.Content = Loc.T("هذا الشهر", "This month");
        (TaxQuickBox.Items[1] as ComboBoxItem)!.Content = Loc.T("هذا الربع", "This quarter");
        (TaxQuickBox.Items[2] as ComboBoxItem)!.Content = Loc.T("هذه السنة", "This year");
        TaxRunButton.Content = Loc.T("حساب الإقرار", "Calculate");
        TaxPrintButton.Content = Loc.T("طباعة", "Print");
        TaxCsvButton.Content = Loc.T("تصدير CSV", "Export CSV");
        Ui.Col(TaxGrid, Loc.T("اليوم", "Day"), nameof(TaxRow.Day), 1);
        Ui.Col(TaxGrid, Loc.T("قبل الضريبة", "Net"), nameof(TaxRow.NetText), 1);
        Ui.Col(TaxGrid, Loc.T("الضريبة", "VAT"), nameof(TaxRow.VatText), 1);
        Ui.Col(TaxGrid, Loc.T("الإجمالي", "Total"), nameof(TaxRow.TotalText), 1);
        Ui.Col(TaxGrid, Loc.T("المرتجعات", "Refunds"), nameof(TaxRow.RefundsText), 1);
        SetTaxRange(0);

        ZatcaTitle.Text = Loc.T("الفوترة الإلكترونية ZATCA", "ZATCA e-invoicing");
        ZatcaCard.Visibility = CanManage && HasZatcaFeature ? Visibility.Visible : Visibility.Collapsed;

        BackupTitle.Text = Loc.T("النسخ الاحتياطي والاستعادة", "Backup and restore");
        BackupHint.Text = Loc.T("أنشئ نسخة JSON لحفظ المبيعات والمنتجات في ملف، أو استعد ملفاً سابقاً. النسخة اليومية من قاعدة البيانات تُحفظ تلقائياً في مجلد النسخ.", "Create a JSON backup of your sales and products, or restore a saved file. A daily verified database backup is also kept in the backup folder.");
        BackupButton.Content = Loc.T("إنشاء نسخة احتياطية", "Create backup");
        RestoreButton.Content = Loc.T("استعادة نسخة احتياطية", "Restore backup");
        DbBackupButton.Content = Loc.T("نسخة قاعدة البيانات", "Verified DB backup");
        OpenBackupFolderButton.Content = Loc.T("مجلد النسخ", "Backup folder");
        OpenDataFolderButton.Content = Loc.T("مجلد البيانات", "Data folder");

        CloudTitle.Text = Loc.T("صفحة المتجر على الويب", "Online store page");
        CloudUrlLabel.Text = Loc.T("رابط المتجر", "Store link");
        CloudEmailLabel.Text = Loc.T("البريد الإلكتروني للمالك", "Owner email");
        CloudPassLabel.Text = Loc.T("كلمة المرور", "Password");
        CloudConnectButton.Content = Loc.T("ربط المتجر", "Connect store");

        PwTitle.Text = Loc.T("تغيير كلمة المرور", "Change password");
        PwHint.Text = Loc.T("كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل. ستحتاج إلى تسجيل الدخول من جديد بعد التغيير.", "The new password must have at least 6 characters. You must sign in again after the change.");
        PwCurrentLabel.Text = Loc.T("كلمة المرور الحالية", "Current password");
        PwNewLabel.Text = Loc.T("كلمة المرور الجديدة", "New password");
        PwEmailLabel.Text = Loc.T("البريد الإلكتروني للمالك", "Owner email");
        PwSaveButton.Content = Loc.T("تغيير كلمة المرور", "Change password");
        PasswordCard.Visibility = IsOwner ? Visibility.Visible : Visibility.Collapsed;

        FillFields();
        RefreshPrinterPrefs();
        WireLivePreview();
        Loaded += async (_, _) =>
        {
            UpdateLivePreview();
            await LoadCloudStatusAsync();
            await LoadZatcaAsync();
        };
    }

    private bool _loadingPrefs;

    private void RefreshPrinterPrefs()
    {
        var prefs = UiPrefs.Current;
        PrintersChosen.Text = Loc.T("الطابعة المختارة: ", "Selected printer: ") + (string.IsNullOrWhiteSpace(prefs.WindowsPrinter) ? Loc.T("الطابعة الافتراضية في Windows", "Windows default printer") : prefs.WindowsPrinter);
        _loadingPrefs = true;
        ReceiptPreviewBox.IsChecked = prefs.ShowReceiptPreview;
        LabelPreviewBox.IsChecked = prefs.ShowLabelPreview;
        ReportPreviewBox.IsChecked = prefs.ShowReportPreview;
        _loadingPrefs = false;
    }

    private void Preview_Changed(object sender, RoutedEventArgs e)
    {
        if (_loadingPrefs || !IsInitialized || PrintersMsg is null) return;
        var prefs = UiPrefs.Current;
        var receipt = ReceiptPreviewBox.IsChecked == true;
        var label = LabelPreviewBox.IsChecked == true;
        var report = ReportPreviewBox.IsChecked == true;
        if (prefs.ShowReceiptPreview == receipt && prefs.ShowLabelPreview == label && prefs.ShowReportPreview == report) return;
        prefs.SetPreview("receipt", receipt);
        prefs.SetPreview("label", label);
        prefs.SetPreview("report", report);
        prefs.Save();
        PrintersMsg.Text = Loc.T("تم حفظ إعدادات المعاينة. تُطبّق على الطباعة القادمة.", "Preview settings saved. They apply to the next print.");
    }

    private void ManagePrinters_Click(object sender, RoutedEventArgs e)
    {
        PrintersMsg.Text = "";
        var dialog = new PrintersWindow(_session) { Owner = Owner ?? Window.GetWindow(this) };
        dialog.ShowDialog();
        RefreshPrinterPrefs();
        PrintersMsg.Text = Loc.T("الطابعة المختارة: ", "Selected printer: ") + (string.IsNullOrWhiteSpace(UiPrefs.Current.WindowsPrinter) ? Loc.T("الطابعة الافتراضية في Windows", "Windows default printer") : UiPrefs.Current.WindowsPrinter);
    }

    private void ManageAlerts_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new AlertsWindow(_session) { Owner = Owner ?? Window.GetWindow(this) };
        dialog.ShowDialog();
    }

    private void OpenAutomation_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new AutomationWindow(_session) { Owner = Owner ?? Window.GetWindow(this) };
        dialog.ShowDialog();
    }

    private static string ComboText(ComboBox box) => (box.SelectedItem as ComboBoxItem)?.Content?.ToString() ?? "";

    private static void SelectCombo(ComboBox box, string value)
    {
        foreach (ComboBoxItem item in box.Items)
            if ((item.Content as string) == value) { box.SelectedItem = item; return; }
        if (box.Items.Count > 0) box.SelectedIndex = 0;
    }

    private static void SetMsg(TextBlock box, string text, bool ok = true)
    {
        box.Text = text;
        box.Foreground = (Brush)Application.Current.Resources[ok ? "Ok" : "Danger"];
    }

    private void FillFields()
    {
        _filling = true;
        try { FillFieldsCore(); }
        finally { _filling = false; }
        UpdateLivePreview();
    }

    private void FillFieldsCore()
    {
        var s = _session.Settings;
        var seller = s.Seller;
        var store = s.Store;
        var receipt = s.Receipt;

        NameBox.Text = seller.Name;
        VatBox.Text = seller.Vat;
        CrnBox.Text = seller.Crn;
        BranchNameBox.Text = seller.BranchName;
        WebsiteBox.Text = seller.Website;
        AddressBox.Text = seller.Address;
        StreetBox.Text = seller.Street;
        BuildingBox.Text = seller.Building;
        DistrictBox.Text = seller.District;
        CityBox.Text = seller.City;
        PostalBox.Text = seller.Postal;
        LogoBox.Text = seller.Logo;
        PhoneBox.Text = store.Phone;
        CurrencyBox.Text = string.IsNullOrWhiteSpace(store.Currency) ? "SAR" : store.Currency;
        PrefixBox.Text = s.Prefix;

        VatEnabledBox.IsChecked = store.VatEnabled;
        VatIncludedBox.IsChecked = store.VatIncluded;
        AllowNegativeBox.IsChecked = store.AllowNegative;
        ExpiryAlertBox.IsChecked = store.ExpiryAlert;
        AllowLossBox.IsChecked = store.AllowLoss;
        ShowProfitBox.IsChecked = store.ShowProfit;
        MergeReturnsBox.IsChecked = store.MergeReturns;
        OfflineEnabledBox.IsChecked = store.OfflineEnabled;
        OfflineCashOnlyBox.IsChecked = store.OfflineCashOnly;
        CreditSalesBox.IsChecked = store.CreditSales;
        SelectCombo(CurrencyDecimalsBox, store.CurrencyDecimals.ToString(CultureInfo.InvariantCulture));
        SelectCombo(QuantityDecimalsBox, store.QuantityDecimals.ToString(CultureInfo.InvariantCulture));
        VatRateBox.Text = store.VatRate.ToString(CultureInfo.InvariantCulture);
        ReceiptsPerSaleBox.Text = store.ReceiptsPerSale.ToString(CultureInfo.InvariantCulture);

        ReceiptHeaderAr.Text = receipt.HeaderAr;
        ReceiptHeaderEn.Text = receipt.HeaderEn;
        ReceiptFooterAr.Text = receipt.FooterAr;
        ReceiptFooterEn.Text = receipt.FooterEn;
        ThankYouArBox.Text = string.IsNullOrEmpty(receipt.ThankYouAr) ? receipt.FooterAr : receipt.ThankYouAr;
        ThankYouEnBox.Text = string.IsNullOrEmpty(receipt.ThankYouEn) ? receipt.FooterEn : receipt.ThankYouEn;
        ReceiptPhoneBox.Text = receipt.Phone;
        SelectCombo(WidthBox, receipt.Width == "a4" ? "a4" : receipt.Width == "58" ? "58" : "80");
        SelectCombo(FontBox, string.IsNullOrEmpty(receipt.Font) ? "m" : receipt.Font);
        SelectCombo(LangBox, string.IsNullOrEmpty(receipt.Lang) ? "auto" : receipt.Lang);
        SelectCombo(LayoutBox, receipt.Layout is "classic" or "modern" ? receipt.Layout : "classic");
        SelectCombo(LogoPosBox, string.IsNullOrEmpty(receipt.LogoPos) ? "center" : receipt.LogoPos);
        SelectCombo(AlignBox, string.IsNullOrEmpty(receipt.Align) ? "center" : receipt.Align);
        SelectCombo(SpacingBox, string.IsNullOrEmpty(receipt.Spacing) ? "normal" : receipt.Spacing);
        AutoPrintBox.IsChecked = receipt.AutoPrint;
        ShowLogoBox.IsChecked = receipt.ShowLogo;
        ShowHijriBox.IsChecked = receipt.ShowHijri;
        VatLinesBox.IsChecked = receipt.ShowVatLines;
        ShowCashierBox.IsChecked = receipt.ShowCashier;
        ShowCustomerBox.IsChecked = receipt.ShowCustomer;
        ShowBranchBox.IsChecked = receipt.ShowBranch;
        ShowItemSkuBox.IsChecked = receipt.ShowItemSku;
        ShowVatNoBox.IsChecked = receipt.ShowVatNo;
        ShowCrnBox.IsChecked = receipt.ShowCrn;
        ShowAddressBox.IsChecked = receipt.ShowAddress;
        ShowPhoneBox.IsChecked = receipt.ShowPhone;
        ShowEmailBox.IsChecked = receipt.ShowEmail;
        ShowPaymentBox.IsChecked = receipt.ShowPayment;
        ShowBarcodeBox.IsChecked = receipt.ShowBarcode;

        PwEmailBox.Text = _session.AccountEmail;
        CloudEmailBox.Text = _session.AccountEmail;
    }

    // ---------- store details ----------
    private bool ReadStore(out object seller, out object store)
    {
        seller = null!;
        store = null!;
        if (NameBox.Text.Trim().Length == 0) { SetMsg(StoreMsg, Loc.T("اكتب اسم المتجر.", "Enter the store name."), false); return false; }
        if (!int.TryParse(VatRateBox.Text.Trim(), out var vatRate) || vatRate < 0 || vatRate > 100)
        {
            SetMsg(StoreMsg, Loc.T("اكتب نسبة ضريبة صحيحة من 0 إلى 100.", "Enter a VAT rate from 0 to 100."), false);
            return false;
        }
        if (!int.TryParse(ReceiptsPerSaleBox.Text.Trim(), out var copies) || copies < 1 || copies > 5)
        {
            SetMsg(StoreMsg, Loc.T("عدد نسخ الإيصال من 1 إلى 5.", "Receipt copies must be 1 to 5."), false);
            return false;
        }
        var logo = LogoBox.Text.Trim();
        if (logo.Length > 0 && !logo.StartsWith("data:image/", StringComparison.Ordinal))
        {
            SetMsg(StoreMsg, Loc.T("اختر صورة شعار صالحة بصيغة PNG أو JPEG أو WebP.", "Choose a valid logo image in PNG, JPEG or WebP format."), false);
            return false;
        }
        var currency = string.IsNullOrWhiteSpace(CurrencyBox.Text) ? "SAR" : CurrencyBox.Text.Trim().ToUpperInvariant();
        seller = new
        {
            name = NameBox.Text.Trim(),
            vat = VatBox.Text.Trim(),
            crn = CrnBox.Text.Trim(),
            branch_name = BranchNameBox.Text.Trim(),
            website = WebsiteBox.Text.Trim(),
            address = AddressBox.Text.Trim(),
            street = StreetBox.Text.Trim(),
            building = BuildingBox.Text.Trim(),
            district = DistrictBox.Text.Trim(),
            city = CityBox.Text.Trim(),
            postal = PostalBox.Text.Trim(),
            logo,
        };
        store = new
        {
            phone = PhoneBox.Text.Trim(),
            currency,
            currency_decimals = int.TryParse(ComboText(CurrencyDecimalsBox), out var cd) ? cd : 2,
            quantity_decimals = int.TryParse(ComboText(QuantityDecimalsBox), out var qd) ? qd : 0,
            vat_rate = vatRate,
            receipts_per_sale = copies,
            vat_enabled = VatEnabledBox.IsChecked == true,
            vat_included = VatIncludedBox.IsChecked == true,
            allow_negative = AllowNegativeBox.IsChecked == true,
            expiry_alert = ExpiryAlertBox.IsChecked == true,
            allow_loss = AllowLossBox.IsChecked == true,
            show_profit = ShowProfitBox.IsChecked == true,
            merge_returns = MergeReturnsBox.IsChecked == true,
            offline_enabled = OfflineEnabledBox.IsChecked == true,
            offline_cash_only = OfflineCashOnlyBox.IsChecked == true,
            credit_sales = CreditSalesBox.IsChecked == true,
        };
        return true;
    }

    private async void SaveStore_Click(object sender, RoutedEventArgs e)
    {
        StoreMsg.Text = "";
        if (!ReadStore(out var seller, out var store)) return;
        SaveStoreButton.IsEnabled = false;
        try
        {
            var prefix = string.IsNullOrWhiteSpace(PrefixBox.Text) ? "SNS" : PrefixBox.Text.Trim();
            var saved = await _session.Api.PutAsync<SettingsResponse>("/api/settings", new { seller, store, prefix });
            await _session.ReloadAsync(false);
            if (!string.IsNullOrWhiteSpace(saved.Account?.Email)) { _session.AccountEmail = saved.Account!.Email; PwEmailBox.Text = saved.Account.Email; }
            FillFields();
            SetMsg(StoreMsg, Loc.T("تم حفظ بيانات المتجر.", "Store details saved."));
        }
        catch (Exception ex) { SetMsg(StoreMsg, ex.Message, false); }
        finally { SaveStoreButton.IsEnabled = true; }
    }

    private void LogoPick_Click(object sender, RoutedEventArgs e)
    {
        StoreMsg.Text = "";
        var dialog = new OpenFileDialog
        {
            Title = Loc.T("اختر صورة الشعار", "Choose logo image"),
            Filter = "Images (*.png;*.jpg;*.jpeg;*.webp)|*.png;*.jpg;*.jpeg;*.webp",
        };
        if (dialog.ShowDialog() != true) return;
        try
        {
            var bytes = File.ReadAllBytes(dialog.FileName);
            var ext = Path.GetExtension(dialog.FileName).ToLowerInvariant();
            var mime = ext == ".png" ? "png" : ext == ".webp" ? "webp" : "jpeg";
            var dataUrl = $"data:image/{mime};base64,{Convert.ToBase64String(bytes)}";
            if (dataUrl.Length > 160_000)
            {
                SetMsg(StoreMsg, Loc.T("صورة الشعار كبيرة. اختر صورة أصغر من 110 كيلوبايت.", "The logo image is too large. Choose an image smaller than 110 KB."), false);
                return;
            }
            LogoBox.Text = dataUrl;
            SetMsg(StoreMsg, Loc.T("تم اختيار صورة الشعار. اضغط حفظ بيانات المتجر.", "Logo image selected. Press Save store details."));
        }
        catch (Exception ex) { SetMsg(StoreMsg, ex.Message, false); }
    }

    // ---------- receipt design ----------
    private void WireLivePreview()
    {
        if (_previewWired) return;
        _previewWired = true;
        foreach (var box in new[] { ReceiptHeaderAr, ReceiptHeaderEn, ReceiptFooterAr, ReceiptFooterEn, ThankYouArBox, ThankYouEnBox, ReceiptPhoneBox, NameBox, VatBox, CrnBox, BranchNameBox, WebsiteBox, AddressBox, PhoneBox, LogoBox })
            box.TextChanged += (_, _) => UpdateLivePreview();
        foreach (var box in new[] { WidthBox, FontBox, LangBox, LayoutBox, LogoPosBox, AlignBox, SpacingBox })
            box.SelectionChanged += (_, _) => UpdateLivePreview();
        foreach (var box in new[] { ShowLogoBox, ShowHijriBox, VatLinesBox, ShowCashierBox, ShowCustomerBox, ShowBranchBox, ShowItemSkuBox, ShowVatNoBox, ShowCrnBox, ShowAddressBox, ShowPhoneBox, ShowEmailBox, ShowPaymentBox, ShowBarcodeBox })
        {
            box.Checked += (_, _) => UpdateLivePreview();
            box.Unchecked += (_, _) => UpdateLivePreview();
        }
    }

    private void UpdateLivePreview()
    {
        if (_filling || !IsInitialized || LivePreviewViewer is null) return;
        try
        {
            var sampleSettings = BuildReceiptSampleSettings();
            var detail = PrintService.SampleDetail(_session.State.User?.Name ?? Loc.T("كاشير", "Cashier"));
            var doc = PrintService.BuildReceiptFor(detail, sampleSettings);
            LivePreviewViewer.Document = doc;
            LivePreviewViewer.Width = Math.Max(200, doc.PageWidth) + 2;
        }
        catch { /* keep the last good preview */ }
    }

    private static string WidthValue(ComboBox box) => ComboText(box) switch { "a4" => "a4", "58" => "58", _ => "80" };

    private object ReadReceipt() => new
    {
        header_ar = ReceiptHeaderAr.Text.Trim(),
        header_en = ReceiptHeaderEn.Text.Trim(),
        footer_ar = ReceiptFooterAr.Text.Trim(),
        footer_en = ReceiptFooterEn.Text.Trim(),
        thank_you_ar = ThankYouArBox.Text.Trim(),
        thank_you_en = ThankYouEnBox.Text.Trim(),
        width = WidthValue(WidthBox),
        font = ComboText(FontBox),
        lang = ComboText(LangBox),
        layout = ComboText(LayoutBox),
        logo_pos = ComboText(LogoPosBox),
        align = ComboText(AlignBox),
        spacing = ComboText(SpacingBox),
        phone = ReceiptPhoneBox.Text.Trim(),
        auto_print = AutoPrintBox.IsChecked == true,
        show_logo = ShowLogoBox.IsChecked == true,
        show_hijri = ShowHijriBox.IsChecked == true,
        show_vat_lines = VatLinesBox.IsChecked == true,
        show_cashier = ShowCashierBox.IsChecked == true,
        show_customer = ShowCustomerBox.IsChecked == true,
        show_branch = ShowBranchBox.IsChecked == true,
        show_item_sku = ShowItemSkuBox.IsChecked == true,
        show_vat_no = ShowVatNoBox.IsChecked == true,
        show_crn = ShowCrnBox.IsChecked == true,
        show_address = ShowAddressBox.IsChecked == true,
        show_phone = ShowPhoneBox.IsChecked == true,
        show_email = ShowEmailBox.IsChecked == true,
        show_payment = ShowPaymentBox.IsChecked == true,
        show_barcode = ShowBarcodeBox.IsChecked == true,
    };

    private async void SaveReceipt_Click(object sender, RoutedEventArgs e)
    {
        ReceiptMsg.Text = "";
        SaveReceiptButton.IsEnabled = false;
        try
        {
            var saved = await _session.Api.PutAsync<SettingsResponse>("/api/settings", new
            {
                receipt = ReadReceipt(),
                seller = new { crn = CrnBox.Text.Trim(), branch_name = BranchNameBox.Text.Trim(), website = WebsiteBox.Text.Trim() },
            });
            await _session.ReloadAsync(false);
            if (!string.IsNullOrWhiteSpace(saved.Account?.Email)) { _session.AccountEmail = saved.Account!.Email; PwEmailBox.Text = saved.Account.Email; }
            SetMsg(ReceiptMsg, Loc.T("تم حفظ تصميم الإيصال.", "Receipt design saved."));
        }
        catch (Exception ex) { SetMsg(ReceiptMsg, ex.Message, false); }
        finally { SaveReceiptButton.IsEnabled = true; }
    }

    private SettingsData BuildReceiptSampleSettings()
    {
        var baseSettings = _session.Settings;
        var receipt = baseSettings.Receipt;
        var rc = new ReceiptData
        {
            HeaderAr = ReceiptHeaderAr.Text.Trim(), HeaderEn = ReceiptHeaderEn.Text.Trim(),
            FooterAr = ReceiptFooterAr.Text.Trim(), FooterEn = ReceiptFooterEn.Text.Trim(),
            ThankYouAr = ThankYouArBox.Text.Trim(), ThankYouEn = ThankYouEnBox.Text.Trim(),
            Width = WidthValue(WidthBox), Font = ComboText(FontBox), Lang = ComboText(LangBox),
            Layout = ComboText(LayoutBox), LogoPos = ComboText(LogoPosBox), Align = ComboText(AlignBox), Spacing = ComboText(SpacingBox),
            Phone = ReceiptPhoneBox.Text.Trim(), AutoPrint = receipt.AutoPrint,
            ShowLogo = ShowLogoBox.IsChecked == true, ShowHijri = ShowHijriBox.IsChecked == true, ShowVatLines = VatLinesBox.IsChecked == true,
            ShowCashier = ShowCashierBox.IsChecked == true, ShowCustomer = ShowCustomerBox.IsChecked == true, ShowBranch = ShowBranchBox.IsChecked == true,
            ShowItemSku = ShowItemSkuBox.IsChecked == true, ShowVatNo = ShowVatNoBox.IsChecked == true, ShowCrn = ShowCrnBox.IsChecked == true,
            ShowAddress = ShowAddressBox.IsChecked == true, ShowPhone = ShowPhoneBox.IsChecked == true, ShowEmail = ShowEmailBox.IsChecked == true,
            ShowPayment = ShowPaymentBox.IsChecked == true, ShowBarcode = ShowBarcodeBox.IsChecked == true,
        };
        var seller = baseSettings.Seller;
        var sampleSettings = new SettingsData
        {
            Prefix = baseSettings.Prefix,
            Store = new StoreData { Phone = PhoneBox.Text.Trim(), Email = baseSettings.Store.Email, Currency = baseSettings.Store.Currency },
            Receipt = rc,
            Seller = new SellerData
            {
                Name = NameBox.Text.Trim(), Vat = VatBox.Text.Trim(), Crn = CrnBox.Text.Trim(), BranchName = BranchNameBox.Text.Trim(),
                Website = WebsiteBox.Text.Trim(), Address = AddressBox.Text.Trim(), Street = seller.Street, Building = seller.Building,
                District = seller.District, City = seller.City, Postal = seller.Postal, Logo = LogoBox.Text.Trim(),
            },
        };
        return sampleSettings;
    }

    private void TestPrint_Click(object sender, RoutedEventArgs e)
    {
        ReceiptMsg.Text = "";
        try
        {
            var sampleSettings = BuildReceiptSampleSettings();
            var detail = PrintService.SampleDetail(_session.State.User?.Name ?? Loc.T("كاشير", "Cashier"));
            if (PrintService.PrintReceipt(Owner ?? Window.GetWindow(this)!, detail, sampleSettings))
                SetMsg(ReceiptMsg, Loc.T("تم إرسال الإيصال التجريبي إلى الطابعة.", "Test receipt sent to the printer."));
        }
        catch (Exception ex) { SetMsg(ReceiptMsg, ex.Message, false); }
    }

    private void ReceiptPreview_Click(object sender, RoutedEventArgs e)
    {
        ReceiptMsg.Text = "";
        try
        {
            var sampleSettings = BuildReceiptSampleSettings();
            var detail = PrintService.SampleDetail(_session.State.User?.Name ?? Loc.T("كاشير", "Cashier"));
            var window = new ReceiptPreviewWindow(detail, sampleSettings, showDuplicate: false) { Owner = Owner ?? Window.GetWindow(this) };
            window.ShowDialog();
        }
        catch (Exception ex) { SetMsg(ReceiptMsg, ex.Message, false); }
    }

    // ---------- tax return ----------
    private void SetTaxRange(int quickIndex)
    {
        var now = DateTime.Today;
        var from = new DateTime(now.Year, now.Month, 1);
        if (quickIndex == 1) from = new DateTime(now.Year, ((now.Month - 1) / 3) * 3 + 1, 1);
        else if (quickIndex == 2) from = new DateTime(now.Year, 1, 1);
        TaxFromPicker.SelectedDate = from;
        TaxToPicker.SelectedDate = now;
    }

    private void TaxQuick_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!IsLoaded) return;
        SetTaxRange(TaxQuickBox.SelectedIndex);
    }

    private static StackPanel TaxStat(string label, string value)
    {
        var box = new StackPanel { Margin = new Thickness(0, 0, 28, 8), MinWidth = 120 };
        box.Children.Add(new TextBlock { Text = label, Foreground = Ui.Res("Muted"), FontSize = 12 });
        box.Children.Add(new TextBlock { Text = value, FontSize = 19, FontWeight = FontWeights.SemiBold, FlowDirection = FlowDirection.LeftToRight });
        return box;
    }

    private async void TaxRun_Click(object sender, RoutedEventArgs e)
    {
        TaxMsg.Text = Loc.T("جارٍ الحساب...", "Calculating...");
        TaxRunButton.IsEnabled = false;
        try
        {
            var from = (TaxFromPicker.SelectedDate ?? DateTime.Today).Date;
            var to = (TaxToPicker.SelectedDate ?? DateTime.Today).Date;
            if (from > to) throw new Exception(Loc.T("تاريخ البداية بعد تاريخ النهاية.", "The start date is after the end date."));
            var fromMs = new DateTimeOffset(DateTime.SpecifyKind(from, DateTimeKind.Local)).ToUnixTimeMilliseconds();
            var toMs = new DateTimeOffset(DateTime.SpecifyKind(to.AddDays(1).AddMilliseconds(-1), DateTimeKind.Local)).ToUnixTimeMilliseconds();
            using var doc = JsonDocument.Parse(await _session.Api.GetRawAsync($"/api/reports?kind=vat&from={fromMs}&to={toMs}&branch={_session.BranchId}"));
            long net = 0, vat = 0, total = 0, refunds = 0;
            var rows = new List<TaxRow>();
            var printRows = new List<string[]>();
            if (doc.RootElement.TryGetProperty("rows", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var r in arr.EnumerateArray())
                {
                    long Num(string name) => r.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? (long)Math.Round(v.GetDouble()) : 0;
                    var day = r.TryGetProperty("day", out var d) ? d.GetString() ?? "" : "";
                    var rn = Num("net"); var rv = Num("vat"); var rt = Num("total"); var rr = Num("refunds");
                    net += rn; vat += rv; total += rt; refunds += rr;
                    rows.Add(new TaxRow { Day = day, NetText = Loc.Money(rn), VatText = Loc.Money(rv), TotalText = Loc.Money(rt), RefundsText = Loc.Money(rr) });
                    printRows.Add(new[] { day, Loc.Money(rn), Loc.Money(rv), Loc.Money(rt), Loc.Money(rr) });
                }
            }
            TaxGrid.ItemsSource = rows;
            TaxSummaryPanel.Children.Clear();
            TaxSummaryPanel.Children.Add(TaxStat(Loc.T("المبيعات قبل الضريبة", "Taxable sales"), _session.FormatMoney(net)));
            TaxSummaryPanel.Children.Add(TaxStat(Loc.T("الضريبة المستحقة", "VAT due"), _session.FormatMoney(vat)));
            TaxSummaryPanel.Children.Add(TaxStat(Loc.T("المرتجعات", "Refunds"), _session.FormatMoney(refunds)));
            TaxSummaryPanel.Children.Add(TaxStat(Loc.T("الإجمالي مع الضريبة", "Gross total"), _session.FormatMoney(total)));
            _taxFrom = from;
            _taxTo = to;
            _taxHeaders = new List<string>
            {
                Loc.T("اليوم", "Day"), Loc.T("قبل الضريبة", "Net"), Loc.T("الضريبة", "VAT"), Loc.T("الإجمالي", "Total"), Loc.T("المرتجعات", "Refunds"),
            };
            _taxRows = printRows;
            _taxTotals = new[] { Loc.T("الإجمالي", "Total"), Loc.Money(net), Loc.Money(vat), Loc.Money(total), Loc.Money(refunds) };
            TaxPrintButton.IsEnabled = rows.Count > 0;
            TaxCsvButton.IsEnabled = rows.Count > 0;
            TaxMsg.Text = rows.Count == 0 ? Loc.T("لا توجد مبيعات في هذه الفترة.", "No sales in this period.") : "";
        }
        catch (Exception ex) { TaxMsg.Text = ex.Message; }
        finally { TaxRunButton.IsEnabled = true; }
    }

    private void TaxPrint_Click(object sender, RoutedEventArgs e)
    {
        if (_taxRows.Count == 0) { TaxMsg.Text = Loc.T("لا توجد بيانات للطباعة.", "There is no data to print."); return; }
        var rows = new List<string[]>(_taxRows);
        if (_taxTotals is not null) rows.Add(_taxTotals);
        PrintService.PrintTable(Owner ?? Window.GetWindow(this)!, Loc.T("الإقرار الضريبي", "VAT return"), $"{_taxFrom:yyyy-MM-dd} → {_taxTo:yyyy-MM-dd}", _taxHeaders, rows, _session.Settings);
    }

    private void TaxCsv_Click(object sender, RoutedEventArgs e)
    {
        if (_taxRows.Count == 0) return;
        var dialog = new SaveFileDialog
        {
            Title = Loc.T("تصدير الإقرار الضريبي", "Export VAT return"),
            FileName = $"vat-return-{_taxFrom:yyyyMMdd}-{_taxTo:yyyyMMdd}.csv",
            Filter = "CSV file (*.csv)|*.csv",
            InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
        };
        if (dialog.ShowDialog() != true) return;
        static string Csv(string v) => "\"" + (v ?? "").Replace("\"", "\"\"") + "\"";
        var sb = new StringBuilder();
        void Line(IEnumerable<string> cells) => sb.AppendLine(string.Join(",", cells.Select(Csv)));
        Line(_taxHeaders);
        foreach (var r in _taxRows) Line(r);
        if (_taxTotals is not null) Line(_taxTotals);
        try
        {
            File.WriteAllText(dialog.FileName, sb.ToString(), new UTF8Encoding(true));
            TaxMsg.Text = Loc.T("تم حفظ ملف CSV.", "CSV file saved.");
        }
        catch (Exception ex) { TaxMsg.Text = ex.Message; }
    }

    // ---------- ZATCA onboarding ----------
    private async Task LoadZatcaAsync()
    {
        if (!CanManage || !HasZatcaFeature) return;
        try
        {
            var res = await _session.Api.GetAsync<ZatcaResponse>("/api/zatca");
            _zatca = res.Zatca ?? new ZatcaStatus();
            _zatcaError = "";
            _zatcaLoaded = true;
        }
        catch (Exception ex)
        {
            _zatca = null;
            _zatcaError = ex.Message;
            _zatcaLoaded = true;
        }
        RenderZatca();
    }

    private void RunZatca(Func<Task> action) => _ = RunZatcaCoreAsync(action);

    private async Task RunZatcaCoreAsync(Func<Task> action)
    {
        _zatcaError = "";
        _zatcaBusy = true;
        RenderZatca();
        try { await action(); }
        catch (Exception ex) { _zatcaError = ex.Message; }
        finally { _zatcaBusy = false; RenderZatca(); }
    }

    private static StackPanel ZField(string label, UIElement control)
    {
        var box = new StackPanel { Margin = new Thickness(0, 0, 14, 8), MinWidth = 190 };
        box.Children.Add(Ui.Label(label));
        box.Children.Add(control);
        return box;
    }

    private static TextBox ZBox(string text) => new() { Text = text };

    private Button ZButton(string text, string style, Action click)
    {
        var b = new Button { Content = text, Style = (Style)Application.Current.Resources[style], Margin = new Thickness(0, 0, 8, 8), IsEnabled = !_zatcaBusy };
        b.Click += (_, _) => click();
        return b;
    }

    private void RenderZatca()
    {
        if (!CanManage || !HasZatcaFeature) return;
        ZatcaPanel.Children.Clear();
        ZatcaMsg.Foreground = Ui.Res("Muted");
        ZatcaMsg.Text = _zatcaError;
        if (!_zatcaLoaded)
        {
            ZatcaPanel.Children.Add(new TextBlock { Text = Loc.T("جارٍ التحميل...", "Loading..."), Foreground = Ui.Res("Muted") });
            return;
        }
        var z = _zatca;
        if (z is null)
        {
            ZatcaPanel.Children.Add(new TextBlock { Text = Loc.T("تعذر تحميل حالة الفوترة الإلكترونية.", "Could not load the e-invoicing status."), Foreground = Ui.Res("Danger"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 8) });
            ZatcaPanel.Children.Add(ZButton(Loc.T("إعادة المحاولة", "Retry"), "LineButton", () => _ = LoadZatcaAsync()));
            return;
        }
        var stepMap = new Dictionary<string, int> { ["idle"] = 1, ["prepared"] = 2, ["ccsid"] = 3, ["checked"] = 4, ["active"] = 5 };
        var step = stepMap.TryGetValue(z.Step ?? "idle", out var v) ? v : 1;
        var tracker = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
        string[] labels =
        {
            Loc.T("1. تجهيز الوحدة", "1. Prepare unit"), Loc.T("2. الربط بـ OTP", "2. Pair with OTP"),
            Loc.T("3. فحوص الامتثال", "3. Compliance checks"), Loc.T("4. الإنتاج", "4. Go live"),
        };
        for (var i = 0; i < labels.Length; i++)
        {
            var done = step >= i + 2;
            var current = step == i + 1;
            var border = new Border
            {
                CornerRadius = new CornerRadius(7), Padding = new Thickness(10, 6, 10, 6), Margin = new Thickness(0, 0, 6, 6),
                Background = done ? Ui.Res("Forest700") : (current ? Ui.Res("Cream100") : Brushes.Transparent),
                BorderBrush = Ui.Res("Line"), BorderThickness = new Thickness(current ? 1 : 0),
            };
            border.Child = new TextBlock
            {
                Text = (done ? "✓ " : "") + labels[i], FontSize = 12,
                Foreground = done ? Brushes.White : (current ? Ui.Res("Ink") : Ui.Res("Muted")),
            };
            tracker.Children.Add(border);
        }
        ZatcaPanel.Children.Add(tracker);

        if (z.Env == "sandbox" && _session.Settings.Seller.Vat != "399999999900003")
            ZatcaPanel.Children.Add(new TextBlock
            {
                Text = Loc.T("بيئة الاختبار تقبل الرقم الضريبي 399999999900003 فقط. غيّر الرقم من بيانات المتجر أولاً.", "The sandbox only accepts VAT number 399999999900003. Change the VAT number in store details first."),
                Foreground = Ui.Res("Danger"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 8),
            });

        var egs = z.Egs ?? new ZatcaEgs();
        if (step <= 2)
        {
            var fields = new WrapPanel();
            var unit = ZBox(string.IsNullOrWhiteSpace(egs.CommonName) ? "SNS-POS" : egs.CommonName);
            var branch = ZBox(string.IsNullOrWhiteSpace(egs.OrgUnit) ? _session.Settings.Seller.Name : egs.OrgUnit);
            var location = ZBox(string.IsNullOrWhiteSpace(egs.Location) ? _session.Settings.Seller.Address : egs.Location);
            var industry = ZBox(string.IsNullOrWhiteSpace(egs.Industry) ? "Coffee shop" : egs.Industry);
            var serialText = string.IsNullOrWhiteSpace(egs.Serial) ? $"1-SNSPOS|2-1.0|3-{Guid.NewGuid().ToString("N")[..8]}" : egs.Serial;
            var serial = ZBox(serialText);
            var envBox = new ComboBox { Width = 170 };
            envBox.Items.Add(new ComboBoxItem { Content = Loc.T("اختبار Sandbox", "Sandbox"), Tag = "sandbox" });
            envBox.Items.Add(new ComboBoxItem { Content = Loc.T("محاكاة Simulation", "Simulation"), Tag = "simulation" });
            envBox.Items.Add(new ComboBoxItem { Content = Loc.T("إنتاج Production", "Production"), Tag = "production" });
            foreach (ComboBoxItem item in envBox.Items)
                if ((item.Tag as string) == (z.Env ?? "sandbox")) { envBox.SelectedItem = item; break; }
            if (envBox.SelectedItem is null) envBox.SelectedIndex = 0;
            fields.Children.Add(ZField(Loc.T("اسم الوحدة", "Unit name"), unit));
            fields.Children.Add(ZField(Loc.T("الفرع", "Branch"), branch));
            fields.Children.Add(ZField(Loc.T("الموقع", "Location"), location));
            fields.Children.Add(ZField(Loc.T("النشاط", "Industry"), industry));
            fields.Children.Add(ZField(Loc.T("الرقم التسلسلي", "EGS serial"), serial));
            fields.Children.Add(ZField(Loc.T("البيئة", "Environment"), envBox));
            ZatcaPanel.Children.Add(fields);
        }

        var buttons = new WrapPanel();
        if (step <= 2 && step == 1 || step == 2)
        {
            // The prepare button is shown on idle and prepared so the unit can be re-prepared.
            var unitBox = FindZBox(0); var branchBox = FindZBox(1); var locationBox = FindZBox(2);
            var industryBox = FindZBox(3); var serialBox = FindZBox(4); var envCombo = FindZCombo();
            buttons.Children.Add(ZButton(step == 2 ? Loc.T("إعادة تجهيز الوحدة", "Prepare unit again") : Loc.T("تجهيز الوحدة", "Prepare unit"), step == 2 ? "LineButton" : "PrimaryButton", () =>
            {
                var env = FormWindow.ComboValue(envCombo);
                var serialValue = serialBox.Text.Trim();
                var commonName = unitBox.Text.Trim();
                var orgUnit = branchBox.Text.Trim();
                var location = locationBox.Text.Trim();
                var industry = industryBox.Text.Trim();
                RunZatca(async () =>
                {
                    var res = await _session.Api.PutAsync<ZatcaResponse>("/api/zatca", new
                    {
                        env, egs = new { vat = _session.Settings.Seller.Vat, serial = serialValue, commonName, orgUnit, location, industry },
                    });
                    if (res.Zatca is not null) _zatca = res.Zatca;
                });
            }));
        }
        if (step == 2)
        {
            var otpBox = ZBox("");
            otpBox.FlowDirection = FlowDirection.LeftToRight;
            var otpPanel = new WrapPanel { Margin = new Thickness(0, 4, 0, 4) };
            otpPanel.Children.Add(ZField(Loc.T("رمز الربط OTP", "Pairing OTP"), otpBox));
            ZatcaPanel.Children.Add(otpPanel);
            ZatcaPanel.Children.Add(new TextBlock
            {
                Text = string.IsNullOrWhiteSpace(z.EnvOtpHint) ? Loc.T("أدخل رمز OTP من بوابة فاتورة لهذه البيئة.", "Enter the OTP from the Fatoora portal for this environment.") : z.EnvOtpHint,
                Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, FontSize = 12, Margin = new Thickness(0, 0, 0, 8),
            });
            buttons.Children.Add(ZButton(Loc.T("ربط الوحدة", "Pair unit"), "PrimaryButton", () =>
            {
                var otp = otpBox.Text.Trim();
                RunZatca(async () =>
                {
                    var res = await _session.Api.PostAsync<ZatcaResponse>("/api/zatca/onboard", new { otp });
                    if (!res.Ok) throw new Exception(string.IsNullOrWhiteSpace(res.Error) ? "Rejected" : res.Error);
                    if (res.Zatca is not null) _zatca = res.Zatca;
                });
            }));
        }
        if (step == 3)
        {
            ZatcaPanel.Children.Add(new TextBlock { Text = "✓ " + Loc.T("تم إصدار شهادة الامتثال.", "The compliance certificate is issued."), Foreground = Ui.Res("Ok"), Margin = new Thickness(0, 0, 0, 8) });
            buttons.Children.Add(ZButton(Loc.T("تشغيل فحوص الامتثال", "Run compliance checks"), "PrimaryButton", () => RunZatca(async () =>
            {
                var res = await _session.Api.PostAsync<ZatcaResponse>("/api/zatca/compliance-checks", new { });
                if (!res.Ok) throw new Exception(string.IsNullOrWhiteSpace(res.Error) ? "Rejected" : res.Error);
                if (res.Zatca is not null) _zatca = res.Zatca;
            })));
        }
        if (step == 4)
        {
            ZatcaPanel.Children.Add(new TextBlock { Text = "✓ " + Loc.T("نجحت فحوص الامتثال.", "Compliance checks passed."), Foreground = Ui.Res("Ok"), Margin = new Thickness(0, 0, 0, 6) });
            ZatcaPanel.Children.Add(new TextBlock
            {
                Text = Loc.T("بعد الانتقال إلى الإنتاج تُوقَّع كل فاتورة وتبلَّغ لهيئة الزكاة تلقائياً.", "After going live, every invoice is signed and reported to ZATCA automatically."),
                Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, FontSize = 12, Margin = new Thickness(0, 0, 0, 8),
            });
            buttons.Children.Add(ZButton(Loc.T("الانتقال إلى الإنتاج", "Go to production"), "PrimaryButton", () => RunZatca(async () =>
            {
                var res = await _session.Api.PostAsync<ZatcaResponse>("/api/zatca/production", new { });
                if (!res.Ok) throw new Exception(string.IsNullOrWhiteSpace(res.Error) ? "Rejected" : res.Error);
                if (res.Zatca is not null) _zatca = res.Zatca;
            })));
        }
        if (step == 5)
        {
            ZatcaPanel.Children.Add(new TextBlock { Text = "✓ " + Loc.T("الفوترة الإلكترونية مفعّلة.", "E-invoicing is active."), Foreground = Ui.Res("Ok"), Margin = new Thickness(0, 0, 0, 6) });
            var info = Loc.T("العداد: ", "Counter: ") + z.Icv + "   |   " + Loc.T("بانتظار الإرسال: ", "Pending: ") + z.Pending;
            if (z.Pcsid is not null && !string.IsNullOrWhiteSpace(z.Pcsid.NotAfter))
                info += "   |   " + Loc.T("انتهاء الشهادة: ", "Certificate ends: ") + z.Pcsid.NotAfter[..Math.Min(10, z.Pcsid.NotAfter.Length)];
            ZatcaPanel.Children.Add(new TextBlock { Text = info, Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 8) });
            if (z.Pending > 0)
            {
                buttons.Children.Add(ZButton(Loc.T("إعادة إرسال الفواتير المعلقة", "Retry pending invoices"), "PrimaryButton", () => RunZatca(async () =>
                {
                    await _session.Api.PostAsync<JsonElement>("/api/zatca/queue", new { });
                    var st = await _session.Api.GetAsync<ZatcaResponse>("/api/zatca");
                    if (st.Zatca is not null) _zatca = st.Zatca;
                })));
            }
        }
        if (buttons.Children.Count > 0) ZatcaPanel.Children.Add(buttons);

        if (z.Compliance is { Count: > 0 })
        {
            ZatcaPanel.Children.Add(new TextBlock { Text = Loc.T("نتائج فحوص الامتثال", "Compliance check results"), FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 6, 0, 4) });
            foreach (var c in z.Compliance)
            {
                var line = $"{(c.Ok ? "✓" : "✗")} {c.Label}: {c.Status}";
                if (c.Messages is { Count: > 0 }) line += " — " + string.Join(" · ", c.Messages);
                if (line.Length > 400) line = line[..400];
                ZatcaPanel.Children.Add(new TextBlock { Text = line, Foreground = c.Ok ? Ui.Res("Ok") : Ui.Res("Danger"), TextWrapping = TextWrapping.Wrap, FontSize = 12, Margin = new Thickness(0, 0, 0, 2) });
            }
        }
    }

    // Helpers to reach the EGS input controls inside the fields panel.
    private TextBox FindZBox(int index)
    {
        var fields = ZatcaPanel.Children.OfType<WrapPanel>().FirstOrDefault((w) => w.Children.Count >= 6 && w.Children[0] is StackPanel sp && sp.Children.Count == 2 && sp.Children[1] is TextBox);
        if (fields is null) return new TextBox();
        var boxes = fields.Children.OfType<StackPanel>().Select((sp) => sp.Children.OfType<TextBox>().FirstOrDefault()).Where((t) => t is not null).Cast<TextBox>().ToList();
        return index < boxes.Count ? boxes[index] : new TextBox();
    }

    private ComboBox FindZCombo()
    {
        var fields = ZatcaPanel.Children.OfType<WrapPanel>().FirstOrDefault((w) => w.Children.Count >= 6 && w.Children[0] is StackPanel sp && sp.Children.Count == 2 && sp.Children[1] is TextBox);
        return fields?.Children.OfType<StackPanel>().Select((sp) => sp.Children.OfType<ComboBox>().FirstOrDefault()).FirstOrDefault((c) => c is not null) ?? new ComboBox();
    }

    // ---------- backup and restore ----------
    private async void Backup_Click(object sender, RoutedEventArgs e)
    {
        BackupMsg.Text = "";
        BackupButton.IsEnabled = false;
        try
        {
            var raw = await _session.Api.GetRawAsync("/api/backup");
            var today = DateTime.Today.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            var dialog = new SaveFileDialog
            {
                Title = Loc.T("حفظ النسخة الاحتياطية", "Save backup"),
                FileName = $"sns-backup-{today}.json",
                Filter = "SnS backup (*.json)|*.json",
                InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
            };
            if (dialog.ShowDialog() == true)
            {
                File.WriteAllText(dialog.FileName, raw);
                SetMsg(BackupMsg, Loc.T("تم إنشاء النسخة الاحتياطية بنجاح.", "Backup created successfully."));
            }
        }
        catch (Exception ex) { SetMsg(BackupMsg, ex.Message, false); }
        finally { BackupButton.IsEnabled = true; }
    }

    private async void Restore_Click(object sender, RoutedEventArgs e)
    {
        BackupMsg.Text = "";
        var dialog = new OpenFileDialog
        {
            Title = Loc.T("اختر ملف النسخة الاحتياطية", "Choose backup file"),
            Filter = "SnS backup (*.json)|*.json",
            InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
        };
        if (dialog.ShowDialog() != true) return;
        string raw;
        int products, sales;
        bool hasSettings;
        try
        {
            raw = File.ReadAllText(dialog.FileName);
            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) throw new Exception("invalid");
            products = root.TryGetProperty("products", out var p) && p.ValueKind == JsonValueKind.Array ? p.GetArrayLength() : 0;
            sales = root.TryGetProperty("sales", out var s) && s.ValueKind == JsonValueKind.Array ? s.GetArrayLength() : 0;
            hasSettings = root.TryGetProperty("settings", out var st) && st.ValueKind == JsonValueKind.Object;
            if (products == 0 && sales == 0 && !hasSettings) throw new Exception("empty");
        }
        catch
        {
            SetMsg(BackupMsg, Loc.T("هذا الملف ليس نسخة احتياطية من SnS. اختر الملف الذي حفظته سابقاً.", "That file is not a SnS backup. Choose the backup file you saved earlier."), false);
            return;
        }
        if (!Ui.Confirm(Window.GetWindow(this),
                Loc.T($"استعادة نسخة احتياطية؟\n\nالمنتجات: {products}\nالمبيعات: {sales}\n\nتستبدل الاستعادة البيانات الحالية بمحتوى الملف. لا يمكن التراجع.", $"Restore this backup?\n\nProducts: {products}\nSales: {sales}\n\nRestoring replaces the current products, sales and settings. This cannot be undone."),
                Loc.T("استعادة نسخة احتياطية", "Restore backup"), danger: true, confirmText: Loc.T("استعادة", "Restore"))) return;
        BackupMsg.Text = Loc.T("جارٍ الاستعادة...", "Restoring...");
        try
        {
            await _session.Api.PostRawAsync<JsonElement>("/api/backup", "{\"backup\":" + raw + "}");
            await _session.ReloadAsync();
            FillFields();
            SetMsg(BackupMsg, Loc.T("تمت استعادة النسخة الاحتياطية بنجاح.", "Backup restored successfully."));
        }
        catch (Exception ex) { SetMsg(BackupMsg, ex.Message, false); }
    }

    private async void DbBackup_Click(object sender, RoutedEventArgs e)
    {
        BackupMsg.Text = "";
        DbBackupButton.IsEnabled = false;
        try
        {
            var result = await Backend.Current.CreateBackupAsync();
            if (!result.Ok || result.Backup is null)
                throw new Exception(result.Message.Length > 0 ? result.Message : Loc.T("تعذر إنشاء النسخة الاحتياطية.", "Could not create the backup."));
            var size = (result.Backup.Size / 1048576.0).ToString("0.00", CultureInfo.InvariantCulture);
            SetMsg(BackupMsg, Loc.T($"تم إنشاء نسخة قاعدة بيانات موثوقة: {result.Backup.Name} ({size} MB)", $"Verified database backup created: {result.Backup.Name} ({size} MB)"));
            if (Ui.Confirm(Window.GetWindow(this), Loc.T("فتح مجلد النسخ؟", "Open backup folder?"), Loc.T("نسخة احتياطية", "Backup"), confirmText: Loc.T("فتح المجلد", "Open folder")))
                OpenFolder(result.Folder);
        }
        catch (Exception ex) { SetMsg(BackupMsg, ex.Message, false); }
        finally { DbBackupButton.IsEnabled = true; }
    }

    private void OpenBackupFolder_Click(object sender, RoutedEventArgs e) => OpenFolder(Path.Combine(Backend.Current.DataDir, "backups"));
    private void OpenDataFolder_Click(object sender, RoutedEventArgs e) => OpenFolder(Backend.Current.DataDir);

    private static void OpenFolder(string folder)
    {
        try
        {
            Directory.CreateDirectory(folder);
            Process.Start(new ProcessStartInfo("explorer.exe", $"\"{folder}\"") { UseShellExecute = true });
        }
        catch { /* explorer is optional */ }
    }

    // ---------- cloud connection ----------
    private async Task LoadCloudStatusAsync()
    {
        try
        {
            var cloud = await _session.Api.GetAsync<CloudStatus>("/local-cloud/status");
            if (cloud.Connected)
            {
                CloudStatusText.Text = Loc.T("الحالة: متصل", "Status: connected") + " — " + cloud.Email + "\n" + cloud.Url;
                CloudUrlBox.Text = cloud.Url;
                CloudEmailBox.Text = cloud.Email;
            }
            else
            {
                CloudStatusText.Text = Loc.T("الحالة: غير متصل بصفحة المتجر على الويب.", "Status: not connected to an online store page.");
            }
        }
        catch { CloudStatusText.Text = Loc.T("الحالة: غير متصل.", "Status: not connected."); }
    }

    private async void CloudConnect_Click(object sender, RoutedEventArgs e)
    {
        CloudMsg.Text = "";
        var url = CloudUrlBox.Text.Trim();
        var email = CloudEmailBox.Text.Trim();
        var secret = CloudSecretBox.Password;
        if (url.Length == 0 || email.Length == 0 || secret.Length == 0)
        {
            SetMsg(CloudMsg, Loc.T("اكتب رابط المتجر والبريد وكلمة المرور.", "Enter the store link, email and password."), false);
            return;
        }
        CloudConnectButton.IsEnabled = false;
        try
        {
            var result = await _session.Api.PostAsync<JsonElement>("/local-cloud/connect", new { url, email, secret });
            CloudSecretBox.Password = "";
            var hasData = result.TryGetProperty("hasData", out var hd) && hd.ValueKind == JsonValueKind.True;
            var msg = Loc.T("تم ربط المتجر بنجاح.", "Store connected successfully.");
            if (hasData) msg += Loc.T(" يوجد لهذا المتجر مخزون ومبيعات على الويب. يمكنك استعادة نسخة احتياطية لبدء العمل على هذا الجهاز.", " This store has products or sales online. You can restore a backup to start on this computer.");
            SetMsg(CloudMsg, msg);
            await LoadCloudStatusAsync();
        }
        catch (Exception ex) { SetMsg(CloudMsg, ex.Message, false); }
        finally { CloudConnectButton.IsEnabled = true; }
    }

    // ---------- password ----------
    private async void PwSave_Click(object sender, RoutedEventArgs e)
    {
        PwMsg.Text = "";
        var current = PwCurrentBox.Password;
        var next = PwNewBox.Password;
        var email = PwEmailBox.Text.Trim();
        if (current.Length == 0 || next.Length == 0 || email.Length == 0)
        {
            SetMsg(PwMsg, Loc.T("اكتب كلمة المرور الحالية والجديدة والبريد الإلكتروني.", "Enter the current password, the new password and the email."), false);
            return;
        }
        if (next.Length < 6)
        {
            SetMsg(PwMsg, Loc.T("كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.", "The new password must have at least 6 characters."), false);
            return;
        }
        PwSaveButton.IsEnabled = false;
        try
        {
            await _session.Api.PostAsync<JsonElement>("/api/password", new { current, next, email });
            Ui.Alert(Window.GetWindow(this), Loc.T("تم تغيير كلمة المرور. سجّل الدخول من جديد.", "Password changed. Sign in again."), Loc.T("كلمة المرور", "Password"));
            SessionStore.Clear();
            _session.Api.Csrf = "";
            await _reloadApp();
        }
        catch (Exception ex) { SetMsg(PwMsg, ex.Message, false); }
        finally { PwSaveButton.IsEnabled = true; }
    }
}
