using System.IO;
using System.Windows;
using System.Windows.Threading;

namespace SnSPos.Native;

public partial class App : Application
{
    public static bool TestEdition { get; private set; }
    public static bool SelfTest { get; private set; }
    public static string SelfTestOutput { get; private set; } = "";

    protected override void OnStartup(StartupEventArgs e)
    {
        TestEdition = e.Args.Any((arg) => string.Equals(arg, "--test", StringComparison.OrdinalIgnoreCase));
        SelfTest = e.Args.Any((arg) => string.Equals(arg, "--selftest", StringComparison.OrdinalIgnoreCase));
        SelfTestOutput = Environment.GetEnvironmentVariable("SNS_SELFTEST_OUT") is string path && path.Length > 0
            ? path
            : Path.Combine(Path.GetTempPath(), "sns-selftest.json");
        Loc.Load();
        DispatcherUnhandledException += OnUnhandledException;
        base.OnStartup(e);
    }

    private static void OnUnhandledException(object sender, DispatcherUnhandledExceptionEventArgs e)
    {
        if (SelfTest)
        {
            try { File.WriteAllText(SelfTestOutput, "{\"ok\":false,\"error\":\"unhandled: " + e.Exception.Message.Replace("\"", "'") + "\"}"); }
            catch { /* ignore */ }
            e.Handled = true;
            Current.Shutdown(1);
            return;
        }
        MessageBox.Show(
            Loc.T("حدث خطأ غير متوقع. بياناتك محفوظة. أعد تشغيل التطبيق وحاول مرة أخرى.\n\n" + e.Exception.Message,
                  "Something went wrong. Your data is safe. Restart the app and try again.\n\n" + e.Exception.Message),
            Loc.T("خطأ", "Error"), MessageBoxButton.OK, MessageBoxImage.Error);
        e.Handled = true;
    }
}
