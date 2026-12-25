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
        TitleText.Text = _setup
            ? Loc.T("تسجيل الدخول إلى متجرك", "Sign in to your store")
            : Loc.T("تسجيل الدخول", "Sign in");
        SubText.Text = _setup
            ? Loc.T("استخدم حساب المتجر الذي أنشأه مسؤول المنصة. لا يوجد إنشاء حساب هنا.", "Use the store account created by the platform admin. Accounts are not created here.")
            : Loc.T("سجّل الدخول للمتابعة.", "Sign in to continue.");
        HintText.Text = _setup
            ? Loc.T("أول تسجيل دخول يحتاج اتصالاً بالإنترنت. قد يحتاج هذا الجهاز الجديد إلى موافقة مسؤول المنصة.", "The first sign-in needs the internet. This new computer may need platform admin approval.")
            : Loc.T("الموظفون: الاسم ورمز الدخول. المالك: البريد وكلمة المرور.", "Employees: name and PIN. Owner: email and password.");
        StoreWrap.Visibility = _setup ? Visibility.Visible : Visibility.Collapsed;
        StorePlaceholder.Text = Loc.T("رابط المتجر (https://.../s/store)", "Store link (https://.../s/store)");
        IdentPlaceholder.Text = _setup
            ? Loc.T("البريد الإلكتروني", "Email")
            : Loc.T("البريد الإلكتروني أو اسم الموظف", "Email or employee name");
        PassPlaceholder.Text = _setup
            ? Loc.T("كلمة المرور", "Password")
            : Loc.T("كلمة المرور أو رمز PIN", "Password or PIN");
        SubmitButton.Content = _setup
            ? Loc.T("تسجيل الدخول والمتابعة", "Sign in and continue")
            : Loc.T("تسجيل الدخول", "Sign in");
        ContactTitle.Text = Loc.T("المبيعات والدعم", "Sales and support");
        ContactNote.Text = Loc.T("لشراء أنظمة ERP أو لطلب الدعم داخل التطبيق.", "For ERP purchases or help in the app.");
        LangButton.Content = Loc.IsArabic ? "English" : "العربية";
        IdentPlaceholder.FlowDirection = Loc.Direction;
        PassPlaceholder.FlowDirection = Loc.Direction;
    }

    private void Lang_Click(object sender, RoutedEventArgs e)
    {
        Loc.SetLanguage(!Loc.IsArabic);
        ApplyTexts();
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
        var storeUrl = StoreBox.Text.Trim();
        if (_setup && string.IsNullOrWhiteSpace(storeUrl))
        {
            ShowErr(Loc.T("اكتب رابط المتجر. افتح صفحة متجرك في المتصفح وانسخ الرابط.", "Enter the store link. Open your store page in the browser and copy the address."));
            return;
        }
        SubmitButton.IsEnabled = false;
        SubmitButton.Content = Loc.T("جارٍ التحقق...", "Checking...");
        try
        {
            if (_setup)
            {
                object body = new { url = storeUrl, email = ident.ToLowerInvariant(), secret };
                try
                {
                    var setup = await _api.PostAsync<JsonElement>("/local-cloud/enrol", body);
                    if (setup.ValueKind == JsonValueKind.Object
                        && setup.TryGetProperty("pending", out var pending)
                        && pending.ValueKind == JsonValueKind.True)
                    {
                        var message = setup.TryGetProperty("message", out var m) ? m.GetString() : null;
                        ShowErr(string.IsNullOrWhiteSpace(message)
                            ? Loc.T("أُرسل هذا الجهاز الجديد إلى مسؤول المنصة للموافقة. بعد الموافقة سجّل الدخول مرة أخرى.", "This new computer was sent to the platform admin for approval. After the admin accepts it, sign in again.")
                            : message!);
                        return;
                    }
                    if (setup.ValueKind == JsonValueKind.Object
                        && setup.TryGetProperty("csrf", out var csrfProp)
                        && csrfProp.ValueKind == JsonValueKind.String)
                        _api.Csrf = csrfProp.GetString() ?? "";
                }
                catch (ApiException ex) when (ex.Code == "already_setup") { /* account exists on this computer: sign in */ }
                _setup = false;
                StoreWrap.Visibility = Visibility.Collapsed;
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
            SubmitButton.Content = _setup
                ? Loc.T("تسجيل الدخول والمتابعة", "Sign in and continue")
                : Loc.T("تسجيل الدخول", "Sign in");
        }
    }
}
