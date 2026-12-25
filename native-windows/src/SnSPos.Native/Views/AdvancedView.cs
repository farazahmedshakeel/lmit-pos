using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Advanced settings and diagnostics for the owner or technician.</summary>
public sealed class AdvancedView : UserControl
{
    private readonly AppSession _session;
    private readonly TextBlock _diag = new()
    {
        FontFamily = new System.Windows.Media.FontFamily("Consolas, Courier New"),
        FlowDirection = FlowDirection.LeftToRight,
        TextWrapping = TextWrapping.Wrap,
        Background = Ui.Res("Cream100"),
        Padding = new Thickness(12),
    };
    private readonly TextBlock _status = Ui.Status();

    public AdvancedView(AppSession session)
    {
        _session = session;
        FlowDirection = Loc.Direction;
        var panel = new StackPanel { MaxWidth = 900, HorizontalAlignment = HorizontalAlignment.Stretch };

        var info = new StackPanel();
        info.Children.Add(Ui.SectionTitle(Loc.T("حالة النظام", "System status")));
        info.Children.Add(new TextBlock
        {
            Text = Loc.T("هذه الصفحة للمسؤول أو الفني. لا تحتاجها للبيع اليومي.", "This page is for the owner or technician. You do not need it for daily sales."),
            Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 10),
        });
        var buttons = new WrapPanel();
        var refresh = Ui.Button(Loc.T("تحديث الحالة", "Refresh status"), "PrimaryButton", (_, _) => _ = LoadAsync(), 8);
        var openData = Ui.Button(Loc.T("فتح مجلد البيانات", "Open data folder"), "LineButton", (_, _) => OpenFolder(Backend.Current.DataDir), 8);
        var openBackups = Ui.Button(Loc.T("فتح مجلد النسخ", "Open backup folder"), "LineButton", (_, _) => OpenFolder(Path.Combine(Backend.Current.DataDir, "backups")), 0);
        foreach (var b in new[] { refresh, openData, openBackups }) { b.Margin = new Thickness(0, 0, 8, 4); buttons.Children.Add(b); }
        info.Children.Add(buttons);
        panel.Children.Add(Ui.Card(info));

        var diagCard = new StackPanel();
        diagCard.Children.Add(Ui.SectionTitle(Loc.T("التشخيص المفصل", "Detailed diagnostics")));
        diagCard.Children.Add(new TextBlock { Text = Loc.T("معلومات تقنية للدعم والفني فقط.", "Technical information for support and technicians only."), Foreground = Ui.Res("Muted"), Margin = new Thickness(0, 0, 0, 8) });
        diagCard.Children.Add(_diag);
        panel.Children.Add(Ui.Card(diagCard));

        var root = new DockPanel();
        var header = Ui.PageHeader(Loc.T("إعدادات متقدمة", "Advanced settings"), Loc.T("حالة النظام والتشخيص والدعم الفني.", "System status, diagnostics and technical support."));
        DockPanel.SetDock(header, Dock.Top);
        root.Children.Add(header);
        DockPanel.SetDock(_status, Dock.Bottom);
        root.Children.Add(_status);
        root.Children.Add(new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = panel });
        Content = root;
        Loaded += async (_, _) => await LoadAsync();
    }

    private static void OpenFolder(string folder)
    {
        try
        {
            Directory.CreateDirectory(folder);
            Process.Start(new ProcessStartInfo("explorer.exe", $"\"{folder}\"") { UseShellExecute = true });
        }
        catch { /* explorer is optional */ }
    }

    private async Task LoadAsync()
    {
        _status.Text = Loc.T("جارٍ التحميل...", "Loading...");
        try
        {
            var cloud = await _session.Api.GetAsync<CloudStatus>("/local-cloud/status");
            var lines = new List<string>
            {
                "app_version: 1.0.0-native",
                "edition: " + (App.TestEdition ? "test" : "user"),
                "os: " + Environment.OSVersion.VersionString,
                "framework: " + System.Runtime.InteropServices.RuntimeInformation.FrameworkDescription,
                $"local_service: {_session.Api.BaseUrl}",
                "data_dir: " + Backend.Current.DataDir,
                "branch: " + _session.BranchName,
                $"user: {_session.State.User?.Name ?? ""} ({_session.State.User?.Role ?? ""})",
                "cloud_connected: " + (cloud.Connected ? "yes" : "no"),
                "cloud_url: " + (cloud.Url.Length > 0 ? cloud.Url : "-"),
                "cloud_store: " + (cloud.StoreName.Length > 0 ? cloud.StoreName : "-"),
                "output_language: " + (Loc.IsArabic ? "ar" : "en"),
            };
            _diag.Text = string.Join("\n", lines);
            _status.Text = "";
        }
        catch (Exception ex)
        {
            _status.Text = ex.Message;
            _diag.Text = "data_dir: " + Backend.Current.DataDir;
        }
    }
}
