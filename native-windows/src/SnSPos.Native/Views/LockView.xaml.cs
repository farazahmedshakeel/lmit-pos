using System.Diagnostics;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class LockView : UserControl
{
    private readonly ApiClient _api;
    private readonly Func<Task> _onUnlocked;
    private readonly string _storeUrl = "";

    public LockView(ApiClient api, ApiException error, Func<Task> onUnlocked)
    {
        InitializeComponent();
        _api = api; _onUnlocked = onUnlocked;
        FlowDirection = Loc.Direction;
        EmailLabel.Text = Loc.T("البريد الإلكتروني", "Email");
        PassLabel.Text = Loc.T("كلمة المرور", "Password");
        UnlockButton.Content = Loc.T("فتح القفل", "Unlock");
        CloseButton.Content = Loc.T("إغلاق التطبيق", "Close app");
        OpenPageButton.Content = Loc.T("فتح صفحة المتجر", "Open store page");
        if (error.Code == "machine_bound")
        {
            _storeUrl = error.StoreUrl;
            HeadingText.Text = Loc.T("هذا المتجر يعمل على جهاز آخر", "This store works on another computer");
            MessageText.Text = Loc.T("الحساب مرتبط بجهاز Windows واحد. يمكنك عرض المبيعات من صفحة المتجر على الويب، أو طلب نقل المتجر من الدعم.", "The account is linked to one Windows computer. View sales on the web store page, or ask support to move the store.");
            UnlockPanel.Visibility = Visibility.Collapsed;
            if (!string.IsNullOrWhiteSpace(_storeUrl)) OpenPageButton.Visibility = Visibility.Visible;
        }
        else
        {
            HeadingText.Text = Loc.T("الاتصال بالإنترنت مطلوب", "Internet connection needed");
            MessageText.Text = error.Message + "\n" + Loc.T("اتصل بالإنترنت ثم اكتب البريد وكلمة المرور لفتح التطبيق.", "Connect to the internet, then enter your email and password to unlock the app.");
        }
    }

    private void ShowErr(string message)
    {
        ErrText.Text = message;
        ErrText.Visibility = Visibility.Visible;
    }

    private void PassBox_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter) Unlock_Click(sender, e);
    }

    private async void Unlock_Click(object sender, RoutedEventArgs e)
    {
        ErrText.Visibility = Visibility.Collapsed;
        var email = EmailBox.Text.Trim();
        var password = PassBox.Password;
        if (string.IsNullOrWhiteSpace(email) || string.IsNullOrWhiteSpace(password)) { ShowErr(Loc.T("اكتب البريد الإلكتروني وكلمة المرور.", "Enter the email and password.")); return; }
        UnlockButton.IsEnabled = false;
        try
        {
            await _api.PostAsync<JsonElement>("/local-licence/unlock", new { identifier = email, password });
            var login = await _api.LoginAsync(email, password);
            _api.Csrf = login.Csrf;
            await _onUnlocked();
        }
        catch (Exception ex) { ShowErr(ex.Message); UnlockButton.IsEnabled = true; }
    }

    private void OpenPage_Click(object sender, RoutedEventArgs e)
    {
        if (!string.IsNullOrWhiteSpace(_storeUrl) && Uri.TryCreate(_storeUrl, UriKind.Absolute, out var uri) && (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp))
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
    }

    private void Close_Click(object sender, RoutedEventArgs e) => Window.GetWindow(this)?.Close();
}
