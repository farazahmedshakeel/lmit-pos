using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class OnboardingView : UserControl
{
    private readonly ApiClient _api;
    private readonly Func<Task> _done;

    public OnboardingView(ApiClient api, ApiState state, Func<Task> done)
    {
        InitializeComponent();
        _api = api; _done = done;
        FlowDirection = Loc.Direction;
        TitleText.Text = Loc.T("إعداد متجرك", "Set up your store");
        SubText.Text = Loc.T("اكتب بيانات المتجر الأساسية. ستظهر هذه البيانات على الفواتير.", "Enter the basic store details. They appear on your receipts.");
        NameLabel.Text = Loc.T("اسم المتجر", "Store name");
        VatLabel.Text = Loc.T("الرقم الضريبي", "VAT number");
        CurrencyLabel.Text = Loc.T("العملة", "Currency");
        AddressLabel.Text = Loc.T("العنوان", "Address");
        PhoneLabel.Text = Loc.T("الهاتف", "Phone");
        HintText.Text = Loc.T("الرقم الضريبي المطلوب 15 رقماً ويبدأ وينتهي بالرقم 3.", "The VAT number is 15 digits and starts and ends with 3.");
        SaveButton.Content = Loc.T("حفظ والمتابعة", "Save and continue");
        CurrencyBox.SelectedIndex = 0;
    }

    private async void Save_Click(object sender, RoutedEventArgs e)
    {
        ErrText.Visibility = Visibility.Collapsed;
        var name = NameBox.Text.Trim();
        var vat = VatBox.Text.Trim();
        if (string.IsNullOrWhiteSpace(name))
        {
            ShowErr(Loc.T("اكتب اسم المتجر.", "Enter the store name."));
            return;
        }
        if (string.IsNullOrWhiteSpace(vat))
        {
            ShowErr(Loc.T("اكتب الرقم الضريبي.", "Enter the VAT number."));
            return;
        }
        var currency = (CurrencyBox.SelectedItem as ComboBoxItem)?.Content?.ToString() ?? "SAR";
        SaveButton.IsEnabled = false;
        try
        {
            await _api.PutAsync<JsonElement>("/api/settings", new
            {
                seller = new { name, vat, address = AddressBox.Text.Trim() },
                store = new { currency, phone = PhoneBox.Text.Trim() },
            });
            await _api.PostAsync<JsonElement>("/api/onboarding", new { });
            await _done();
        }
        catch (ApiException ex) { ShowErr(ex.Message); SaveButton.IsEnabled = true; }
        catch (Exception ex) { ShowErr(ex.Message); SaveButton.IsEnabled = true; }
    }

    private void ShowErr(string message)
    {
        ErrText.Text = message;
        ErrText.Visibility = Visibility.Visible;
    }
}
