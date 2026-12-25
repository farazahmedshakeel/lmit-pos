using System.Net.Http;
using System.Printing;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using SnSPos.Native.Services;

namespace SnSPos.Native.Views;

/// <summary>Devices and printers: Windows printers, network printers, print agent, print mode and print history.</summary>
public sealed class PrintersWindow : Window
{
    public sealed class WinPrinter
    {
        public string Name { get; init; } = "";
        public string DisplayName { get; init; } = "";
        public string Description { get; init; } = "";
        public bool IsDefault { get; init; }
        public bool Active { get; init; }
        public string Kind { get; init; } = "other";
        public int Score { get; init; }
        public bool Recommended { get; set; }
    }

    private static readonly Regex LabelRe = new("(label|zebra|godex|argox|datamax|dymo|brother\\s*ql|ql-?[0-9]{3}|tsc\\b|barcode|sticker)", RegexOptions.IgnoreCase);
    private static readonly Regex Receipt58Re = new("(58\\s*mm|58mm|rp58|xp-?58|tm-?m10|mobile\\s*printer|portable)", RegexOptions.IgnoreCase);
    private static readonly Regex Receipt80Re = new("(80\\s*mm|80mm|receipt|thermal|\\bpos\\b|epson|tm[- ]?[a-z]|xprinter|xp-?|rongta|rp80|gprinter|gp-?80|bixolon|srp-?|sunmi|\\bstar\\b|tsp\\d|citizen|ct-?s|zebra|godex)", RegexOptions.IgnoreCase);
    private static readonly Regex A4Re = new("(a4|laser|office|pdf|inkjet|deskjet|pixma|laserjet|officejet|onenote|xps|fax)", RegexOptions.IgnoreCase);

    private readonly AppSession _session;
    private List<PrinterInfo> _printers = new();
    private List<PrintJobInfo> _jobs = new();
    private List<WinPrinter> _winPrinters = new();
    private string _winError = "";
    private bool _sysLoading;
    private bool _sysLoaded;

    private readonly StackPanel _winPanel = new();
    private readonly StackPanel _printerPanel = new();
    private readonly StackPanel _jobsPanel = new();
    private readonly TextBlock _agentStatus = new() { Foreground = Ui.Res("Muted"), VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(8, 0, 0, 0) };
    private readonly TextBlock _chosenText = new() { Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 8, 0, 0) };
    private readonly Border _hintBox = new() { Background = Ui.Res("Cream100"), CornerRadius = new CornerRadius(8), Padding = new Thickness(12), Margin = new Thickness(0, 8, 0, 0), Visibility = Visibility.Collapsed };
    private readonly TextBlock _hintText = new() { TextWrapping = TextWrapping.Wrap };
    private readonly TextBlock _status = Ui.Status();
    private readonly CheckBox _previewReceipt = new() { Content = Loc.T("الإيصال", "Receipt"), Margin = new Thickness(0, 0, 16, 0), IsChecked = UiPrefs.Current.ShowReceiptPreview };
    private readonly CheckBox _previewLabel = new() { Content = Loc.T("الملصقات", "Labels"), Margin = new Thickness(0, 0, 16, 0), IsChecked = UiPrefs.Current.ShowLabelPreview };
    private readonly CheckBox _previewReport = new() { Content = Loc.T("التقارير", "Reports"), Margin = new Thickness(0, 0, 16, 0), IsChecked = UiPrefs.Current.ShowReportPreview };

    private bool CanManage => string.Equals(_session.State.User?.Role, "owner", StringComparison.OrdinalIgnoreCase)
        || (_session.State.User?.Permissions.Contains("settings.manage") ?? false);

    public PrintersWindow(AppSession session)
    {
        _session = session;
        Title = Loc.T("الأجهزة والطابعات", "Devices and printers");
        Width = 1100;
        Height = 780;
        MinWidth = 780;
        MinHeight = 560;
        FlowDirection = Loc.Direction;
        Background = Ui.Res("Cream50");
        WindowStartupLocation = WindowStartupLocation.CenterOwner;

        var body = new StackPanel { Margin = new Thickness(16) };
        body.Children.Add(Ui.PageHeader(Loc.T("الأجهزة والطابعات", "Devices and printers"), Loc.T("إعدادات الطباعة والطابعات المتصلة بالجهاز.", "Printing setup and printers connected to this computer.")));

        // Windows printers
        var winCard = new StackPanel();
        var winHead = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
        var refreshWin = Ui.Button(Loc.T("تحديث", "Refresh"), "LineButton", (_, _) => _ = LoadSystemAsync(), 0);
        DockPanel.SetDock(refreshWin, Dock.Right);
        winHead.Children.Add(refreshWin);
        var winTitles = new StackPanel();
        winTitles.Children.Add(new TextBlock { Text = Loc.T("طابعات Windows", "Windows printers"), FontSize = 15, FontWeight = FontWeights.SemiBold });
        winTitles.Children.Add(new TextBlock { Text = Loc.T("الطابعات المثبتة في لوحة تحكم Windows. اختر طابعة الإيصالات مرة واحدة.", "Printers installed in Windows Control Panel. Pick the receipt printer once."), Foreground = Ui.Res("Muted"), FontSize = 12, TextWrapping = TextWrapping.Wrap });
        winHead.Children.Add(winTitles);
        winCard.Children.Add(winHead);
        winCard.Children.Add(_winPanel);
        var modeRow = new WrapPanel { Margin = new Thickness(0, 8, 0, 0) };
        modeRow.Children.Add(new TextBlock { Text = Loc.T("معاينة قبل الطباعة: ", "Preview before printing: "), VerticalAlignment = VerticalAlignment.Center, Foreground = Ui.Res("Muted") });
        modeRow.Children.Add(_previewReceipt);
        modeRow.Children.Add(_previewLabel);
        modeRow.Children.Add(_previewReport);
        winCard.Children.Add(modeRow);
        var chosenRow = new WrapPanel { Margin = new Thickness(0, 2, 0, 0) };
        var testChosen = Ui.Button(Loc.T("طباعة صفحة اختبار", "Test page"), "LineButton", (_, _) => TestChosenPrinter(), 0);
        chosenRow.Children.Add(new TextBlock { Text = Loc.T("الطابعة المختارة: ", "Selected printer: "), Foreground = Ui.Res("Muted"), VerticalAlignment = VerticalAlignment.Center });
        _chosenText.VerticalAlignment = VerticalAlignment.Center;
        chosenRow.Children.Add(_chosenText);
        chosenRow.Children.Add(new Border { Width = 12 });
        chosenRow.Children.Add(testChosen);
        winCard.Children.Add(chosenRow);
        body.Children.Add(Ui.Card(winCard));

        // Connect a printer quick hints
        var quick = new StackPanel();
        quick.Children.Add(new TextBlock { Text = Loc.T("توصيل طابعة", "Connect a printer"), FontSize = 15, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 8) });
        var quickRow = new WrapPanel();
        quickRow.Children.Add(Ui.Button(Loc.T("هذا الجهاز (USB / Bluetooth)", "This device (USB / Bluetooth)"), "LineButton", (_, _) => ShowHint("device"), 8));
        quickRow.Children.Add(Ui.Button(Loc.T("طابعة شبكة (IP)", "Network printer (IP)"), "LineButton", (_, _) => { ShowHint("network"); if (CanManage) _ = ShowPrinterFormAsync(null); }, 8));
        quickRow.Children.Add(Ui.Button(Loc.T("iPad / iPhone (AirPrint)", "iPad / iPhone (AirPrint)"), "LineButton", (_, _) => ShowHint("airprint"), 8));
        quick.Children.Add(quickRow);
        _hintBox.Child = _hintText;
        quick.Children.Add(_hintBox);
        body.Children.Add(Ui.Card(quick));

        // Network printers
        var netCard = new StackPanel();
        var netHead = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
        netHead.Children.Add(Ui.Button(Loc.T("إضافة طابعة", "Add printer"), "BrassButton", (_, _) => _ = ShowPrinterFormAsync(null), 8));
        netHead.Children.Add(Ui.Button(Loc.T("وكيل الطباعة", "Print agent"), "LineButton", (_, _) => ShowAgentDialog(), 8));
        var netTitles = new StackPanel { Margin = new Thickness(0, 0, 12, 6) };
        netTitles.Children.Add(new TextBlock { Text = Loc.T("الطابعات", "Printers"), FontSize = 15, FontWeight = FontWeights.SemiBold });
        netTitles.Children.Add(new TextBlock { Text = Loc.T("طابعات الحرارة عبر الشبكة (ESC/POS) للفواتير وتقارير الصندوق. تُحفظ إعدادات كل طابعة في المتجر.", "Network thermal receipt printers (ESC/POS) for receipts and register reports. Each printer is saved in the store."), Foreground = Ui.Res("Muted"), FontSize = 12, TextWrapping = TextWrapping.Wrap });
        netHead.Children.Insert(0, netTitles);
        netCard.Children.Add(netHead);
        var agentRow = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
        agentRow.Children.Add(new TextBlock { Text = Loc.T("وكيل الطباعة: ", "Print agent: "), Foreground = Ui.Res("Muted"), VerticalAlignment = VerticalAlignment.Center });
        agentRow.Children.Add(_agentStatus);
        agentRow.Children.Add(Ui.Button(Loc.T("اختبار الوكيل", "Test agent"), "LineButton", (_, _) => _ = RefreshAgentAsync(), 0));
        netCard.Children.Add(agentRow);
        _printerPanel.Margin = new Thickness(0, 0, 0, 4);
        netCard.Children.Add(_printerPanel);
        body.Children.Add(Ui.Card(netCard));

        // Print history
        var histCard = new StackPanel();
        histCard.Children.Add(new TextBlock { Text = Loc.T("سجل الطباعة", "Print history"), FontSize = 15, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 8) });
        histCard.Children.Add(_jobsPanel);
        histCard.Children.Add(new TextBlock { Text = Loc.T("اضغط \"إعادة\" على مهمة فاشلة لإرسالها مرة أخرى بنفس رقمها، فلا تُطبع مرتين.", "Press Retry on a failed job to send it again with the same job id, so it never prints twice."), Foreground = Ui.Res("Muted"), FontSize = 12, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 6, 0, 0) });
        body.Children.Add(Ui.Card(histCard));

        body.Children.Add(_status);
        Content = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = body };
        _previewReceipt.Checked += (_, _) => SetPreview();
        _previewReceipt.Unchecked += (_, _) => SetPreview();
        _previewLabel.Checked += (_, _) => SetPreview();
        _previewLabel.Unchecked += (_, _) => SetPreview();
        _previewReport.Checked += (_, _) => SetPreview();
        _previewReport.Unchecked += (_, _) => SetPreview();
        Loaded += async (_, _) =>
        {
            if (CanManage) await LoadAsync();
            await LoadSystemAsync();
        };
    }

    private string BranchName(int id) => _session.State.Branches.FirstOrDefault((b) => b.Id == id)?.Name ?? $"#{id}";

    private static string Label(string ar, string en) => Loc.T(ar, en);

    private void SetStatus(string text, bool error = false)
    {
        _status.Text = text;
        _status.Foreground = error ? Ui.Res("Danger") : Ui.Res("Muted");
    }

    // ---------- Windows printers ----------

    public static List<WinPrinter> ReadWindowsPrinters(out string error)
    {
        error = "";
        var list = new List<WinPrinter>();
        try
        {
            var server = new LocalPrintServer();
            var defaultName = "";
            try { defaultName = server.DefaultPrintQueue?.FullName ?? ""; } catch { /* no default */ }
            var queues = server.GetPrintQueues(new[] { EnumeratedPrintQueueTypes.Local, EnumeratedPrintQueueTypes.Connections });
            foreach (var q in queues)
            {
                try
                {
                    var full = q.FullName ?? q.Name ?? "";
                    var text = $"{full} {q.Name} {q.Description} {SafeDriver(q)}";
                    var bad = PrintQueueStatus.Error | PrintQueueStatus.PaperProblem | PrintQueueStatus.Offline | PrintQueueStatus.Paused
                        | PrintQueueStatus.DoorOpen | PrintQueueStatus.NotAvailable | PrintQueueStatus.UserIntervention | PrintQueueStatus.OutputBinFull
                        | PrintQueueStatus.PaperOut | PrintQueueStatus.PagePunt;
                    var active = (q.QueueStatus & bad) == 0;
                    var isDefault = !string.IsNullOrWhiteSpace(defaultName) && (full == defaultName || q.Name == defaultName);
                    var kind = "other";
                    if (LabelRe.IsMatch(text)) kind = "label";
                    else if (Receipt58Re.IsMatch(text)) kind = "58";
                    else if (Receipt80Re.IsMatch(text)) kind = "80";
                    else if (A4Re.IsMatch(text)) kind = "a4";
                    var score = kind == "label" ? 55 : kind == "80" ? 60 : kind == "58" ? 40 : kind == "a4" ? 10 : 0;
                    if (Regex.IsMatch(text, "receipt|thermal|\\bpos\\b", RegexOptions.IgnoreCase)) score += 20;
                    if (Regex.IsMatch(text, "epson|xprinter|rongta|gprinter|bixolon|sunmi|star", RegexOptions.IgnoreCase)) score += 10;
                    if (isDefault) score += 15;
                    score += active ? 20 : -30;
                    list.Add(new WinPrinter { Name = full, DisplayName = q.Name ?? full, Description = q.Description ?? "", IsDefault = isDefault, Active = active, Kind = kind, Score = score });
                }
                catch { /* skip a printer that cannot be read */ }
            }
            var ordered = list.OrderByDescending((p) => p.Score).ThenBy((p) => p.DisplayName, StringComparer.CurrentCultureIgnoreCase).ToList();
            var recommended = ordered.FirstOrDefault((p) => p.Active && (p.Kind == "80" || p.Kind == "58"))
                ?? ordered.FirstOrDefault((p) => p.Active && p.Kind != "a4")
                ?? ordered.FirstOrDefault((p) => p.Active);
            if (recommended is not null) recommended.Recommended = true;
            return ordered;

            static string SafeDriver(PrintQueue q) { try { return q.QueueDriver?.Name ?? ""; } catch { return ""; } }
        }
        catch (Exception ex)
        {
            error = ex.Message;
            return list;
        }
    }

    public static List<string> WindowsPrinterNames()
    {
        try { return ReadWindowsPrinters(out _).Select((p) => p.Name).Where((n) => !string.IsNullOrWhiteSpace(n)).Distinct().ToList(); }
        catch { return new List<string>(); }
    }

    private async Task LoadSystemAsync()
    {
        _sysLoading = true;
        RenderWindows();
        await Task.Run(() => { _winPrinters = ReadWindowsPrinters(out _winError); });
        _winPrinters = _winPrinters.OrderByDescending((p) => p.Score).ThenBy((p) => p.DisplayName, StringComparer.CurrentCultureIgnoreCase).ToList();
        var recommended = _winPrinters.FirstOrDefault((p) => p.Active && (p.Kind == "80" || p.Kind == "58"))
            ?? _winPrinters.FirstOrDefault((p) => p.Active && p.Kind != "a4")
            ?? _winPrinters.FirstOrDefault((p) => p.Active);
        foreach (var p in _winPrinters) p.Recommended = ReferenceEquals(p, recommended);
        _sysLoading = false;
        _sysLoaded = true;
        RenderWindows();
    }

    private static string KindLabel(string kind) => kind switch
    {
        "80" => Loc.T("إيصال 80 مم", "80mm receipt"),
        "58" => Loc.T("إيصال 58 مم", "58mm receipt"),
        "a4" => "A4",
        "label" => Loc.T("طابعة ملصقات", "Label printer"),
        _ => Loc.T("طابعة", "Printer"),
    };

    private void RenderWindows()
    {
        _winPanel.Children.Clear();
        var chosen = UiPrefs.Current.WindowsPrinter;
        _chosenText.Text = string.IsNullOrWhiteSpace(chosen) ? Loc.T("الطابعة الافتراضية في Windows", "Windows default printer") : chosen;
        if (_sysLoading && !_sysLoaded)
        {
            _winPanel.Children.Add(new TextBlock { Text = Loc.T("جار قراءة طابعات Windows...", "Reading Windows printers..."), Foreground = Ui.Res("Muted") });
            return;
        }
        if (!string.IsNullOrWhiteSpace(_winError) && _winPrinters.Count == 0)
        {
            _winPanel.Children.Add(new TextBlock { Text = _winError, Foreground = Ui.Res("Danger"), TextWrapping = TextWrapping.Wrap });
            return;
        }
        if (_winPrinters.Count == 0)
        {
            _winPanel.Children.Add(new TextBlock { Text = Loc.T("لا توجد طابعات. ثبّت تعريف الطابعة في Windows ثم اضغط تحديث.", "No printers found. Install the printer driver in Windows, then press Refresh."), Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap });
            return;
        }
        foreach (var p in _winPrinters)
        {
            var selected = !string.IsNullOrWhiteSpace(chosen) && chosen == p.Name;
            var row = new Border
            {
                BorderBrush = Ui.Res("Line"), BorderThickness = new Thickness(selected ? 1.5 : 1), CornerRadius = new CornerRadius(8),
                Padding = new Thickness(10, 7, 10, 7), Margin = new Thickness(0, 0, 0, 6),
                Background = selected ? Ui.Res("Cream100") : Brushes.White,
            };
            var grid = new Grid();
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var info = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            var nameWrap = new WrapPanel();
            nameWrap.Children.Add(new TextBlock { Text = string.IsNullOrWhiteSpace(p.DisplayName) ? p.Name : p.DisplayName, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 8, 0) });
            nameWrap.Children.Add(TextChip(KindLabel(p.Kind)));
            if (p.Recommended) nameWrap.Children.Add(TextChip(Loc.T("مقترحة", "Recommended"), "Forest700"));
            if (p.IsDefault) nameWrap.Children.Add(TextChip(Loc.T("افتراضية في Windows", "Windows default")));
            info.Children.Add(nameWrap);
            if (!string.IsNullOrWhiteSpace(p.Description)) info.Children.Add(new TextBlock { Text = p.Description, Foreground = Ui.Res("Muted"), FontSize = 11.5, TextTrimming = TextTrimming.CharacterEllipsis });
            if (!p.Active) info.Children.Add(new TextBlock { Text = Loc.T("غير متاحة", "Inactive"), Foreground = Ui.Res("Danger"), FontSize = 11.5 });
            grid.Children.Add(info);
            var pill = new Border
            {
                CornerRadius = new CornerRadius(10), Padding = new Thickness(9, 3, 9, 3), Margin = new Thickness(8, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center,
                Background = p.Active ? (Brush)Ui.Res("Forest700") : (Brush)Ui.Res("Cream200"),
            };
            pill.Child = new TextBlock { Text = p.Active ? Loc.T("جاهزة", "Ready") : Loc.T("غير متاحة", "Inactive"), Foreground = p.Active ? Brushes.White : (Brush)Ui.Res("Muted"), FontSize = 11.5 };
            Grid.SetColumn(pill, 1);
            grid.Children.Add(pill);
            var actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            var name = p.Name;
            actions.Children.Add(Ui.Button(selected ? Loc.T("مختارة", "Selected") : Loc.T("استخدام", "Use"), selected ? "PrimaryButton" : "LineButton", (_, _) => PickWindowsPrinter(name), 6));
            actions.Children.Add(Ui.Button(Loc.T("طباعة اختبار", "Test print"), "LineButton", (_, _) => TestWindowsPrinter(name), 0));
            Grid.SetColumn(actions, 2);
            grid.Children.Add(actions);
            row.Child = grid;
            _winPanel.Children.Add(row);
        }
    }

    private static Border TextChip(string text, string brushKey = "Cream200")
    {
        return new Border
        {
            CornerRadius = new CornerRadius(8), Padding = new Thickness(7, 1, 7, 1), Margin = new Thickness(0, 0, 6, 0), VerticalAlignment = VerticalAlignment.Center,
            Background = (Brush)Application.Current.Resources[brushKey],
            Child = new TextBlock { Text = text, FontSize = 11, Foreground = brushKey == "Cream200" ? (Brush)Ui.Res("Ink") : Brushes.White },
        };
    }

    private void PickWindowsPrinter(string name)
    {
        UiPrefs.Current.WindowsPrinter = name;
        UiPrefs.Current.Save();
        RenderWindows();
        SetStatus(Loc.T($"تم اختيار طابعة الإيصالات: {name}", $"Receipt printer selected: {name}"));
    }

    private void TestWindowsPrinter(string name)
    {
        SetStatus("");
        if (PrintService.PrintSampleTo(name, _session.Settings))
            SetStatus(Loc.T("تم إرسال صفحة الاختبار إلى الطابعة.", "Test page sent to the printer."));
        else
            SetStatus(Loc.T("تعذرت الطباعة. راجع الطابعة في إعدادات Windows.", "The print did not start. Check the printer in Windows settings."), true);
    }

    private void TestChosenPrinter()
    {
        var chosen = UiPrefs.Current.WindowsPrinter;
        if (string.IsNullOrWhiteSpace(chosen))
        {
            var p = _winPrinters.FirstOrDefault((x) => x.IsDefault) ?? _winPrinters.FirstOrDefault((x) => x.Active);
            if (p is null) { SetStatus(Loc.T("لا توجد طابعة متاحة.", "No printer is available."), true); return; }
            chosen = p.Name;
        }
        TestWindowsPrinter(chosen);
    }

    private void SetPreview()
    {
        var prefs = UiPrefs.Current;
        var receipt = _previewReceipt.IsChecked == true;
        var label = _previewLabel.IsChecked == true;
        var report = _previewReport.IsChecked == true;
        if (prefs.ShowReceiptPreview == receipt && prefs.ShowLabelPreview == label && prefs.ShowReportPreview == report) return;
        prefs.SetPreview("receipt", receipt);
        prefs.SetPreview("label", label);
        prefs.SetPreview("report", report);
        prefs.Save();
        SetStatus(Loc.T("تم حفظ إعدادات المعاينة. تُطبّق على الطباعة القادمة.", "Preview settings saved. They apply to the next print."));
    }

    // ---------- Connect hints ----------

    private void ShowHint(string kind)
    {
        string[] steps = kind switch
        {
            "device" => new[]
            {
                Loc.T("اضغط طباعة على أي إيصال.", "Press Print on any receipt."),
                Loc.T("اختر الطابعة في النافذة إن لم تختر طابعة من قائمة طابعات Windows.", "Pick the printer in the dialog if no Windows printer was selected above."),
                Loc.T("اختر الطابعة من قائمة طابعات Windows هنا حتى لا تختارها كل مرة.", "Choose the printer from the Windows printers list here so you do not pick it each time."),
            },
            "network" => new[]
            {
                Loc.T("اضغط إضافة طابعة.", "Press Add printer."),
                Loc.T("اختر Windows agent أو Epson ePOS أو Star WebPRNT.", "Choose Windows agent, Epson ePOS or Star WebPRNT."),
                Loc.T("أدخل عنوان IP للطابعة مثل 192.168.1.50 ثم احفظ.", "Enter the printer IP address, for example 192.168.1.50, then save."),
            },
            _ => new[]
            {
                Loc.T("صل الجهاز بنفس شبكة الواي فاي للطابعة.", "Connect the device to the same Wi-Fi as the printer."),
                Loc.T("اضغط طباعة على أي إيصال.", "Press Print on any receipt."),
                Loc.T("اختر طابعة AirPrint في النافذة التي تفتح.", "Pick the AirPrint printer in the window that opens."),
            },
        };
        _hintText.Text = Loc.T("الخطوات:", "Steps:") + "\n" + string.Join("\n", steps.Select((s, i) => $"{i + 1}. {s}"));
        _hintBox.Visibility = Visibility.Visible;
    }

    // ---------- Network printers ----------

    private async Task LoadAsync()
    {
        try
        {
            var res = await _session.Api.GetAsync<PrintersResponse>("/api/printers");
            _printers = res.Printers;
            var jobs = await _session.Api.GetAsync<PrintJobsResponse>("/api/print-jobs?limit=20");
            _jobs = jobs.Jobs;
            RenderPrinters();
            RenderJobs();
            SetStatus("");
        }
        catch (Exception ex) { SetStatus(ex.Message, true); }
    }

    private async Task RefreshAgentAsync()
    {
        _agentStatus.Text = Loc.T("جار التحقق من وكيل الطباعة...", "Checking print agent...");
        var (ok, error, version) = await PrinterDispatch.AgentHealthAsync();
        var cfg = UiPrefs.Current;
        if (ok) _agentStatus.Text = Loc.T($"وكيل Windows متصل ({cfg.AgentUrl})" + (version.Length > 0 ? $" · v{version}" : ""), $"Windows agent connected ({cfg.AgentUrl})" + (version.Length > 0 ? $" · v{version}" : ""));
        else _agentStatus.Text = Loc.T($"وكيل Windows غير متصل ({error})", $"Windows agent not detected ({error})");
        _agentStatus.Foreground = ok ? Ui.Res("Ok") : Ui.Res("Danger");
    }

    private void ShowAgentDialog()
    {
        var form = new FormWindow(this, Loc.T("وكيل الطباعة", "SnS Print Agent"), 560) { Owner = this };
        form.AddHint(Loc.T("وكيل خفيف يعمل في الخلفية على جهاز Windows ويرسل أوامر ESC/POS إلى طابعات الشبكة. ثبّته من مجلد agent في المشروع ثم أدخل العنوان والرمز هنا.",
            "A small background service for Windows that sends ESC/POS to network printers. Install it from the agent folder in the project, then enter its address and token here."));
        var url = form.AddText(Loc.T("عنوان الوكيل المحلي", "Local agent address"), UiPrefs.Current.AgentUrl, ltr: true);
        var token = form.AddText(Loc.T("رمز الوكيل", "Agent token"), UiPrefs.Current.AgentToken, ltr: true);
        form.AddHint(Loc.T("لا يُرسل الرمز إلى الإنترنت؛ يُستخدم فقط للاتصال بالوكيل على هذا الجهاز.", "The token is never sent to the internet; it is only used for the agent on this device."));
        var test = Ui.Button(Loc.T("اختبار الاتصال", "Test connection"), "LineButton", async (_, _) =>
        {
            UiPrefs.Current.AgentUrl = string.IsNullOrWhiteSpace(url.Text) ? "http://127.0.0.1:17890" : url.Text.Trim().TrimEnd('/');
            UiPrefs.Current.AgentToken = token.Text.Trim();
            UiPrefs.Current.Save();
            await RefreshAgentAsync();
            form.ShowError(Loc.T("نتيجة الاختبار: ", "Test result: ") + _agentStatus.Text);
        }, 0);
        form.Add(test);
        form.AddOkCancel(Loc.T("حفظ", "Save"), async () =>
        {
            UiPrefs.Current.AgentUrl = string.IsNullOrWhiteSpace(url.Text) ? "http://127.0.0.1:17890" : url.Text.Trim().TrimEnd('/');
            UiPrefs.Current.AgentToken = token.Text.Trim();
            UiPrefs.Current.Save();
            await RefreshAgentAsync();
            var (ok, error, _) = await PrinterDispatch.AgentHealthAsync();
            if (!ok) { form.ShowError(error); return; }
            SetStatus(Loc.T("تم الحفظ والاتصال بالوكيل.", "Saved and connected to the agent."));
            form.Close();
        });
        form.ShowDialog();
    }

    private void RenderPrinters()
    {
        _printerPanel.Children.Clear();
        if (_printers.Count == 0)
        {
            _printerPanel.Children.Add(new TextBlock { Text = Loc.T("لا توجد طابعات شبكة. أضف طابعة شبكة أو استخدم طابعة Windows.", "No network printers yet. Add a network printer or use a Windows printer."), Foreground = Ui.Res("Muted"), Margin = new Thickness(0, 4, 0, 4) });
            return;
        }
        foreach (var p in _printers)
        {
            var row = new Border { BorderBrush = Ui.Res("Line"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(8), Padding = new Thickness(10, 8, 10, 8), Margin = new Thickness(0, 0, 0, 6), Background = Brushes.White };
            var grid = new Grid();
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.4, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(0.8, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(0.7, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(0.9, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var c0 = new StackPanel();
            var nw = new WrapPanel();
            nw.Children.Add(new TextBlock { Text = p.Name, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 6, 0) });
            if (p.IsDefault) nw.Children.Add(TextChip(Loc.T("افتراضي", "Default"), "Forest700"));
            c0.Children.Add(nw);
            if (!string.IsNullOrWhiteSpace(p.LastError)) c0.Children.Add(new TextBlock { Text = p.LastError, Foreground = Ui.Res("Danger"), FontSize = 11.5, TextWrapping = TextWrapping.Wrap });
            grid.Children.Add(c0);

            var c1 = new StackPanel();
            c1.Children.Add(new TextBlock { Text = p.AddressText, FlowDirection = FlowDirection.LeftToRight });
            c1.Children.Add(new TextBlock { Text = p.TransportText, Foreground = Ui.Res("Muted"), FontSize = 11.5, TextWrapping = TextWrapping.Wrap });
            Grid.SetColumn(c1, 1); grid.Children.Add(c1);

            var c2 = new StackPanel();
            c2.Children.Add(new TextBlock { Text = BranchName(p.BranchId) });
            if (!string.IsNullOrWhiteSpace(p.Terminal)) c2.Children.Add(new TextBlock { Text = p.Terminal, Foreground = Ui.Res("Muted"), FontSize = 11.5 });
            Grid.SetColumn(c2, 2); grid.Children.Add(c2);

            var c3 = new TextBlock { Text = $"{p.PaperWidth}mm · ×{Math.Max(1, p.Copies)}", FlowDirection = FlowDirection.LeftToRight, VerticalAlignment = VerticalAlignment.Center };
            Grid.SetColumn(c3, 3); grid.Children.Add(c3);

            var c4 = new StackPanel();
            c4.Children.Add(new TextBlock { Text = p.StatusText, Foreground = !p.Enabled ? Ui.Res("Muted") : p.LastStatus == "online" ? Ui.Res("Ok") : p.LastStatus == "offline" ? Ui.Res("Danger") : Ui.Res("Muted"), FontWeight = FontWeights.SemiBold });
            c4.Children.Add(new TextBlock { Text = p.LastOkText, Foreground = Ui.Res("Muted"), FontSize = 11 });
            Grid.SetColumn(c4, 4); grid.Children.Add(c4);

            var actions = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
            var printer = p;
            if (printer.Transport != "browser")
                actions.Children.Add(Ui.Button(Loc.T("اختبار الاتصال", "Test"), "LineButton", async (_, _) => await TestConnectionAsync(printer), 4));
            actions.Children.Add(Ui.Button(Loc.T("طباعة اختبار", "Test receipt"), "LineButton", async (_, _) => await TestReceiptAsync(printer), 4));
            if (CanManage) actions.Children.Add(Ui.Button(Loc.T("تعديل", "Edit"), "LineButton", (_, _) => _ = ShowPrinterFormAsync(printer), 4));
            if (CanManage) actions.Children.Add(Ui.Button(Loc.T("حذف", "Delete"), "DangerButton", async (_, _) => await DeletePrinterAsync(printer), 0));
            Grid.SetColumn(actions, 5); grid.Children.Add(actions);

            row.Child = grid;
            _printerPanel.Children.Add(row);
        }
    }

    private Task ShowPrinterFormAsync(PrinterInfo? existing)
    {
        var branches = _session.State.Branches.Count > 0 ? _session.State.Branches : new List<Branch> { new() { Id = 1, Name = "Main" } };
        var form = new FormWindow(this, existing is null ? Loc.T("إضافة طابعة", "Add printer") : Loc.T("تعديل طابعة", "Edit printer"), 620) { Owner = this };
        var name = form.AddText(Loc.T("اسم الطابعة", "Printer name"), existing?.Name ?? "");
        var transport = form.AddCombo(Loc.T("نوع الاتصال", "Connection type"), new[]
        {
            ("agent", Loc.T("Windows Agent (ESC/POS TCP)", "Windows Agent (ESC/POS TCP)")),
            ("epson_epos", "Epson ePOS-Print"),
            ("star_webprnt", "Star WebPRNT"),
            ("browser", Loc.T("المتصفح / نافذة النظام", "Browser / system dialog")),
        }, existing?.Transport ?? "agent");
        var branch = form.AddCombo(Loc.T("الفرع", "Branch"), branches.Select((b) => (b.Id.ToString(), b.Name)), (existing?.BranchId ?? _session.BranchId).ToString());
        var terminal = form.AddText(Loc.T("الجهاز / الطرفية", "Terminal"), existing?.Terminal ?? "");
        var host = form.AddText(Loc.T("عنوان IP", "IP address"), existing?.Host ?? "", ltr: true);
        var port = form.AddText(Loc.T("المنفذ", "Port"), (existing is not null && existing.Port > 0 ? existing.Port : 9100).ToString(), ltr: true);
        var make = form.AddCombo(Loc.T("الشركة المصنعة", "Manufacturer"), new[] { "Epson", "Star", "Xprinter", "Bixolon", "Rongta", "Sunmi", "Gprinter", "Generic ESC/POS" }.Select((m) => (m, m)), existing?.Manufacturer ?? "Generic ESC/POS");
        var model = form.AddText(Loc.T("الطراز", "Model"), existing?.Model ?? "", ltr: true);
        var paper = form.AddCombo(Loc.T("عرض الورق", "Paper width"), new[] { ("58", "58 mm"), ("80", "80 mm") }, existing?.PaperWidth ?? "80");
        var copies = form.AddText(Loc.T("عدد النسخ", "Copies"), (existing?.Copies ?? 1).ToString(), ltr: true);
        var encoding = form.AddCombo(Loc.T("الترميز", "Encoding"), new[] { ("cp1256", "Windows-1256 (Arabic)"), ("cp1252", "Windows-1252 (Latin)"), ("utf8", "UTF-8") }, existing?.Encoding ?? "cp1256");
        var arabic = form.AddCheck(Loc.T("دعم النص العربي", "Arabic text support"), existing?.Arabic ?? true);
        var autocut = form.AddCheck(Loc.T("قص الورق تلقائياً (إن دعمتها الطابعة)", "Auto paper cut (if supported)"), existing?.Autocut ?? true);
        var drawer = form.AddCheck(Loc.T("فتح درج النقود عند الدفع النقدي", "Open cash drawer on cash payment"), existing?.Drawer ?? false);
        var isDefault = form.AddCheck(Loc.T("الطابعة الافتراضية للفواتير", "Default receipt printer"), existing?.IsDefault ?? _printers.Count == 0);
        var enabled = form.AddCheck(Loc.T("مفعلة", "Enabled"), existing?.Enabled ?? true);
        form.AddHint(Loc.T("القص ودرج النقود والترميز العربي تعتمد على طراز الطابعة وبرنامجها. لا يُعتبر الأمر ناجحاً إلا بعد تأكيد الطابعة.", "Cutting, cash drawer and Arabic encoding depend on the printer model and firmware. A command is not reported as successful until the printer confirms it."));

        var portDefault = new[] { ("agent", "9100"), ("epson_epos", "80"), ("star_webprnt", "80"), ("browser", "0") };
        var sync = new Action(() =>
        {
            var t = FormWindow.ComboValue(transport);
            var net = t != "browser";
            host.Visibility = net ? Visibility.Visible : Visibility.Collapsed;
            port.Visibility = net ? Visibility.Visible : Visibility.Collapsed;
            port.IsEnabled = net;
            if (existing is null) port.Text = portDefault.FirstOrDefault((x) => x.Item1 == t).Item2 ?? "9100";
            if (t == "browser") foreach (var c in new[] { arabic, autocut, drawer }) c.IsEnabled = false;
            else { arabic.IsEnabled = true; autocut.IsEnabled = true; drawer.IsEnabled = true; }
            if ((t == "epson_epos" || t == "star_webprnt") && existing is null) arabic.IsChecked = false;
        });
        transport.SelectionChanged += (_, _) => sync();
        sync();

        form.AddOkCancel(existing is null ? Loc.T("حفظ الطابعة", "Save printer") : Loc.T("حفظ التعديلات", "Save changes"), async () =>
        {
            var t = FormWindow.ComboValue(transport);
            var printerName = name.Text.Trim();
            if (printerName.Length == 0) throw new Exception(Loc.T("أدخل اسم الطابعة.", "Enter a printer name."));
            var hostValue = host.Text.Trim();
            hostValue = Regex.Replace(hostValue, "^https?://", "", RegexOptions.IgnoreCase);
            hostValue = Regex.Replace(hostValue, "/.*$", "");
            var portValue = int.TryParse(port.Text.Trim(), out var pnum) ? pnum : 0;
            if (t != "browser")
            {
                if (hostValue.Length == 0 || !Regex.IsMatch(hostValue, "^[A-Za-z0-9.\\-:\\[\\]]+$"))
                    throw new Exception(Loc.T("أدخل عنوان IP أو اسم جهاز صحيح بدون http.", "Enter a valid IP address or hostname without http."));
                if (portValue < 1 || portValue > 65535)
                    throw new Exception(Loc.T("أدخل منفذاً صحيحاً بين 1 و 65535.", "Enter a valid port between 1 and 65535."));
            }
            var copyNum = int.TryParse(copies.Text.Trim(), out var cnum) ? Math.Clamp(cnum, 1, 5) : 1;
            var body = new
            {
                name = printerName, transport = t, host = t == "browser" ? "" : hostValue, port = t == "browser" ? 0 : portValue,
                manufacturer = FormWindow.ComboValue(make), model = model.Text.Trim(),
                branch_id = int.TryParse(FormWindow.ComboValue(branch), out var bid) ? bid : _session.BranchId,
                terminal = terminal.Text.Trim(), paper_width = FormWindow.ComboValue(paper), copies = copyNum,
                autocut = autocut.IsChecked == true, encoding = FormWindow.ComboValue(encoding),
                arabic = arabic.IsChecked == true, drawer = drawer.IsChecked == true,
                is_default = isDefault.IsChecked == true, enabled = enabled.IsChecked == true,
            };
            if (existing is null) await _session.Api.PostAsync<JsonElement>("/api/printers", body);
            else await _session.Api.PutAsync<JsonElement>($"/api/printers/{existing.Id}", body);
            await LoadAsync();
            SetStatus(Loc.T("تم حفظ الطابعة.", "Printer saved."));
            form.Close();
        });
        form.ShowDialog();
        return Task.CompletedTask;
    }

    private async Task DeletePrinterAsync(PrinterInfo printer)
    {
        if (!Ui.Confirm(Window.GetWindow(this), Loc.T($"حذف الطابعة \"{printer.Name}\"؟", $"Delete printer \"{printer.Name}\"?"), Loc.T("حذف طابعة", "Delete printer"), danger: true, confirmText: Loc.T("حذف", "Delete"))) return;
        try
        {
            await _session.Api.DeleteAsync($"/api/printers/{printer.Id}");
            await LoadAsync();
            SetStatus(Loc.T("تم حذف الطابعة.", "Printer deleted."));
        }
        catch (Exception ex) { SetStatus(ex.Message, true); }
    }

    private async Task ReportPrinterStatusAsync(PrinterInfo printer, bool ok, string message)
    {
        var text = message ?? "";
        if (text.Length > 300) text = text[..300];
        try { await _session.Api.PostAsync<JsonElement>($"/api/printers/{printer.Id}/status", new { ok, message = text, kind = "test" }); }
        catch { /* status is best effort */ }
    }

    private static readonly HttpClient ProbeHttp = new() { Timeout = TimeSpan.FromSeconds(6) };

    private async Task TestConnectionAsync(PrinterInfo printer)
    {
        SetStatus("");
        try
        {
            if (printer.Transport == "agent")
            {
                var res = await PrinterDispatch.AgentProbeAsync(printer.Host, printer.Port > 0 ? printer.Port : 9100);
                await ReportPrinterStatusAsync(printer, res.Ok, res.Ok ? "" : (string.IsNullOrWhiteSpace(res.Error) ? "No connection" : res.Error));
                SetStatus(res.Ok ? Loc.T("الطابعة متصلة.", "Printer is reachable.") : (string.IsNullOrWhiteSpace(res.Error) ? Loc.T("تعذر الاتصال بالطابعة.", "Printer is not reachable.") : res.Error), !res.Ok);
            }
            else
            {
                var port = printer.Port > 0 ? printer.Port : 80;
                var url = $"http://{printer.Host}{(port != 80 ? ":" + port : "")}/";
                var ok = false; var message = "";
                try
                {
                    using var res = await ProbeHttp.GetAsync(url);
                    ok = true;
                }
                catch (Exception ex) { message = ex.Message; }
                await ReportPrinterStatusAsync(printer, ok, message);
                SetStatus(ok ? Loc.T("الطابعة تستجيب على الشبكة. أرسل إيصال اختبار للتأكيد.", "Printer answers on the network. Send a test receipt to confirm.") : Loc.T("تعذر اختبار الاتصال. تأكد من العنوان أو أرسل إيصال اختبار.", "Could not test the connection. Check the address or send a test receipt."), !ok);
            }
            await LoadAsync();
            SetStatus(_status.Text);
        }
        catch (Exception ex) { SetStatus(ex.Message, true); }
    }

    private async Task TestReceiptAsync(PrinterInfo printer)
    {
        SetStatus("");
        if (printer.Transport == "browser")
        {
            SetStatus(Loc.T("طابعة المتصفح تستخدم نافذة الطباعة العادية.", "Browser printers use the normal print dialog."));
            return;
        }
        try
        {
            var doc = PrinterDispatch.BuildTestDoc(_session.Settings, Loc.IsArabic);
            var res = await PrinterDispatch.RunJobAsync(_session.Api, printer, doc, "test");
            SetStatus(res.Ok ? Loc.T("تمت طباعة إيصال الاختبار.", "Test receipt printed.") : (string.IsNullOrWhiteSpace(res.Error) ? Loc.T("تعذرت الطباعة.", "The print did not start.") : res.Error), !res.Ok);
            await LoadAsync();
            SetStatus(_status.Text, !res.Ok);
        }
        catch (Exception ex) { SetStatus(ex.Message, true); }
    }

    // ---------- Print history ----------

    private void RenderJobs()
    {
        _jobsPanel.Children.Clear();
        if (_jobs.Count == 0)
        {
            _jobsPanel.Children.Add(new TextBlock { Text = Loc.T("لا يوجد سجل طباعة بعد.", "No print jobs yet."), Foreground = Ui.Res("Muted") });
            return;
        }
        foreach (var job in _jobs)
        {
            var row = new Border { BorderBrush = Ui.Res("Line"), BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(4, 5, 4, 5) };
            var grid = new Grid();
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.3, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.3, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(0.8, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.3, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(0.8, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            grid.Children.Add(new TextBlock { Text = job.WhenText, FontSize = 12 });
            var c1 = new TextBlock { Text = job.PrinterName, FontSize = 12, Margin = new Thickness(6, 0, 0, 0), TextTrimming = TextTrimming.CharacterEllipsis };
            Grid.SetColumn(c1, 1); grid.Children.Add(c1);
            var c2 = new TextBlock { Text = job.TypeText, FontSize = 12, Margin = new Thickness(6, 0, 0, 0) };
            Grid.SetColumn(c2, 2); grid.Children.Add(c2);
            var c3s = new StackPanel { Margin = new Thickness(6, 0, 0, 0) };
            c3s.Children.Add(new TextBlock { Text = job.StatusText, FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = job.Status == "failed" ? Ui.Res("Danger") : job.Status == "completed" ? Ui.Res("Ok") : Ui.Res("Muted") });
            if (!string.IsNullOrWhiteSpace(job.Error)) c3s.Children.Add(new TextBlock { Text = job.Error, FontSize = 11, Foreground = Ui.Res("Muted"), TextWrapping = TextWrapping.Wrap, MaxWidth = 300 });
            Grid.SetColumn(c3s, 3); grid.Children.Add(c3s);
            var c4 = new TextBlock { Text = job.CreatedBy, FontSize = 12, Margin = new Thickness(6, 0, 0, 0) };
            Grid.SetColumn(c4, 4); grid.Children.Add(c4);
            if (job.Status == "failed" && CanManage)
            {
                var retry = Ui.Button(Loc.T("إعادة", "Retry"), "LineButton", async (_, _) => await RetryJobAsync(job), 0);
                Grid.SetColumn(retry, 5);
                grid.Children.Add(retry);
            }
            row.Child = grid;
            _jobsPanel.Children.Add(row);
        }
    }

    private async Task RetryJobAsync(PrintJobInfo job)
    {
        var printer = _printers.FirstOrDefault((p) => p.Id == job.PrinterId);
        if (printer is null) { SetStatus(Loc.T("الطابعة غير موجودة.", "Printer not found."), true); return; }
        try
        {
            JsonObject doc;
            string jobKey;
            using (var res = JsonDocument.Parse(await _session.Api.SendRawAsync(HttpMethod.Post, $"/api/print-jobs/{job.Id}/retry", "{}")))
            {
                var je = res.RootElement.GetProperty("job");
                jobKey = je.TryGetProperty("job_id", out var jk) ? jk.GetString() ?? job.JobId : job.JobId;
                doc = je.TryGetProperty("payload", out var pl) && pl.ValueKind == JsonValueKind.Object
                    ? JsonNode.Parse(pl.GetRawText()) as JsonObject ?? new JsonObject()
                    : new JsonObject();
            }
            var dispatch = await PrinterDispatch.DispatchAsync(printer, doc, jobKey);
            try
            {
                await _session.Api.SendRawAsync(HttpMethod.Patch, $"/api/print-jobs/{job.Id}", JsonSerializer.Serialize(new { status = dispatch.Ok ? "completed" : "failed", error = dispatch.Ok ? "" : (dispatch.Error ?? "Print failed") }));
            }
            catch { /* best effort */ }
            try { await _session.Api.SendRawAsync(HttpMethod.Post, $"/api/printers/{printer.Id}/status", JsonSerializer.Serialize(new { ok = dispatch.Ok, message = dispatch.Ok ? "" : (dispatch.Error ?? ""), kind = "job" })); }
            catch { /* best effort */ }
            await LoadAsync();
            SetStatus(dispatch.Ok ? (dispatch.Duplicate ? dispatch.Message : Loc.T("تمت إعادة الطباعة.", "Reprinted.")) : (dispatch.Error ?? "Print failed"), !dispatch.Ok);
        }
        catch (Exception ex) { SetStatus(ex.Message, true); }
    }
}
