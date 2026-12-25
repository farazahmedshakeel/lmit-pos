using System.Windows;
using SnSPos.Native.Services;

namespace SnSPos.Native;

public partial class MainWindow : Window
{
    private BackendHost? _backend;
    private bool _closingDone;

    public MainWindow()
    {
        InitializeComponent();
        Loaded += OnLoaded;
        Closing += OnClosing;
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        LoadingText.Text = Loc.T("جارٍ تشغيل قاعدة البيانات المحلية...", "Starting the local database...");
        try
        {
            _backend = await BackendHost.StartAsync(App.TestEdition);
            Backend.Current = _backend;
            _backend.Api.SessionChanged += (sid, csrf) => SessionStore.Save(sid, csrf);
            if (!App.TestEdition)
            {
                var saved = SessionStore.Load();
                if (saved is not null) _backend.Api.RestoreSession(saved.Value.Cookie, saved.Value.Csrf);
            }
            if (App.SelfTest)
            {
                var code = await SelfTestRunner.RunAsync(_backend.Api, App.SelfTestOutput, this);
                await _backend.StopAsync();
                _backend = null;
                _closingDone = true;
                Application.Current.Shutdown(code);
                return;
            }
            await ShowStartAsync();
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                Loc.T("تعذر تشغيل خدمة نقاط البيع المحلية.\n\n", "Could not start the local POS service.\n\n") + ex.Message,
                "SnS PoS", MessageBoxButton.OK, MessageBoxImage.Error);
            Close();
        }
    }

    public async Task ShowStartAsync()
    {
        LoadingLayer.Visibility = Visibility.Visible;
        try
        {
            var state = await Backend.Current.Api.GetStateAsync();
            if (state.NeedsSetup || !state.Authed)
            {
                if (!App.TestEdition) SessionStore.Clear();
                ShowLogin(state);
                return;
            }
            if (state.NeedsOnboarding)
            {
                RootHost.Content = new Views.OnboardingView(Backend.Current.Api, state, () => _ = ShowStartAsync());
                LoadingLayer.Visibility = Visibility.Collapsed;
                return;
            }
            await ShowShellAsync(state);
        }
        catch (ApiException ex) when (ex.Code is "licence_locked" or "machine_bound")
        {
            RootHost.Content = new Views.LockView(Backend.Current.Api, ex, () => ShowStartAsync());
            LoadingLayer.Visibility = Visibility.Collapsed;
        }
        catch (Exception ex)
        {
            ShowLogin(null, ex.Message);
        }
    }

    private void ShowLogin(ApiState? state, string? error = null)
    {
        var view = new Views.LoginView(Backend.Current.Api, state, () =>
        {
            _ = ShowStartAsync();
            return Task.CompletedTask;
        }, error);
        RootHost.Content = view;
        LoadingLayer.Visibility = Visibility.Collapsed;
    }

    public async Task ShowShellAsync(ApiState? state = null)
    {
        state ??= await Backend.Current.Api.GetStateAsync();
        if (state.NeedsOnboarding)
        {
            RootHost.Content = new Views.OnboardingView(Backend.Current.Api, state, () => _ = ShowStartAsync());
            LoadingLayer.Visibility = Visibility.Collapsed;
            return;
        }
        RootHost.Content = new Views.MainShell(Backend.Current.Api, state, () => _ = ShowStartAsync());
        LoadingLayer.Visibility = Visibility.Collapsed;
    }

    private async void OnClosing(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        if (_backend is null || _closingDone) return;
        e.Cancel = true;
        var host = _backend;
        _backend = null;
        await host.StopAsync();
        _closingDone = true;
        Close();
    }
}
