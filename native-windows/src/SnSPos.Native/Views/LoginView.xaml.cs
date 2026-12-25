using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

public partial class LoginView : UserControl
{
    private readonly ApiClient _api;
    private readonly Func<Task> _onAuthed;
    private bool _setup;
    private readonly bool _available;

    public LoginView(ApiClient api, ApiState? state, Func<Task> onAuthed, string? error = null)
    {
        InitializeComponent();
        _api = api; _onAuthed = onAuthed;
        _setup = state?.NeedsSetup ?? true;
        _available = state is not null;
        FlowDirection = Loc.Direction;
        IdentBox.Text = state?.InvitedEmail ?? "";
        ApplyTexts();
        if (!_available)
        {
            SubmitButton.IsEnabled = false;
            ShowErr(error ?? Loc.T("تعذر قراءة حالة التطبيق.", "Could not read the app state."));
        }
    }

    private void ApplyTexts()
    {
        FlowDirection = Loc.Direction;
        TitleText.Text = _setup ? Loc.T("تسجيل الدخول إلى متجرك", "Sign in to your store") : Loc.T("تسجيل الدخول", "Sign in");
        SubText.Text = _setup
            ? Loc.T("استخدم البريد الإلكتروني وكلمة المرور اللذين أرسلهما مزوّد الخدمة. أول تسجيل دخول يحتاج اتصالاً بالإنترنت.", "Use the email and password from your provider. The first sign-in needs internet.")
            : Loc.T("أدخل البريد الإلكتروني وكلمة المرور للمتابعة.", "Enter your email and password to continue.");
        StoreLabel.Text = Loc.T("رابط المتجر (اختياري)", "Store link (optional)");
        StoreLabel.Visibility = _setup ? Visibility.Visible : Visibility.Collapsed;
        StoreBox.Visibility = _setup ? Visibility.Visible : Visibility.Collapsed;
        IdentLabel.Text = _setup ? Loc.T("البريد الإلكتروني", "Email") : Loc.T("البريد الإلكتروني أو اسم الموظف", "Email or employee name");
        PassLabel.Text = _setup ? Loc.T("كلمة المرور", "Password") : Loc.T("كلمة المرور أو رمز PIN", "Password or PIN");
        SubmitButton.Content = _setup ? Loc.T("تسجيل الدخول", "Sign in") : Loc.T("دخول", "Sign in");
        LangButton.Content = Loc.IsArabic ? "English" : "العربية";
    }

    private void ShowErr(string message)
    {
        ErrText.Text = message;
        ErrText.Visibility = string.IsNullOrWhiteSpace(message) ? Visibility.Collapsed : Visibility.Visible;
    }

    private void PassBox_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter) Submit_Click(sender, e);
    }

    private void Lang_Click(object sender, RoutedEventArgs e)
    {
        Loc.SetLanguage(!Loc.IsArabic);
        ApplyTexts();
    }

    private async void Submit_Click(object sender, RoutedEventArgs e)
    {
        if (!_available) return;
        ShowErr("");
        var ident = IdentBox.Text.Trim();
        var secret = PassBox.Password;
        if (string.IsNullOrWhiteSpace(ident) || string.IsNullOrWhiteSpace(secret))
        {
            ShowErr(Loc.T("اكتب البريد الإلكتروني وكلمة المرور.", "Enter the email and password."));
            return;
        }
        SubmitButton.IsEnabled = false;
        SubmitButton.Content = Loc.T("جارٍ التحقق...", "Checking...");
        try
        {
            if (_setup)
            {
                var storeUrl = StoreBox.Text.Trim();
                object body = string.IsNullOrWhiteSpace(storeUrl)
                    ? new { email = ident.ToLowerInvariant(), password = secret }
                    : new { email = ident.ToLowerInvariant(), password = secret, storeUrl };
                try { await _api.PostAsync<JsonElement>("/api/setup", body); }
                catch (ApiException ex) when (ex.Code == "already_setup") { /* account was created on an earlier try: sign in */ }
                _setup = false;
                StoreLabel.Visibility = Visibility.Collapsed;
                StoreBox.Visibility = Visibility.Collapsed;
            }
            var res = await _api.LoginAsync(ident, secret);
            if (res.Employee is not null)
                throw new ApiException(Loc.T("سجّل الدخول بحساب صاحب المتجر.", "Sign in with the store owner account."));
            _api.Csrf = res.Csrf;
            await _onAuthed();
        }
        catch (ApiException ex) { ShowErr(ex.Message); }
        catch (Exception ex) { ShowErr(ex.Message); }
        finally
        {
            SubmitButton.IsEnabled = _available;
            SubmitButton.Content = _setup ? Loc.T("تسجيل الدخول", "Sign in") : Loc.T("دخول", "Sign in");
        }
    }
}
