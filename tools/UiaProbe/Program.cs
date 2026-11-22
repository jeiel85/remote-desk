// UiaProbe: 대상 프로세스의 최상위 창마다 UI Automation 트리를 한 번의 캐시 요청으로 읽고,
// "모바일로 다시 그릴 수 있는가"를 가늠하는 지표(요소 수, 이름 있는 비율, 조작 가능한 요소 비율, 읽기 시간)를 낸다.
// 사용법: UiaProbe <출력폴더> <프로세스이름> [<프로세스이름> ...]   (예: UiaProbe out claude OpenCode explorer)
using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;
using Interop.UIAutomationClient;

const int P_Bounds = 30001, P_ProcessId = 30002, P_ControlType = 30003, P_Name = 30005,
    P_IsKeyboardFocusable = 30009, P_IsEnabled = 30010, P_AutomationId = 30011, P_ClassName = 30012,
    P_NativeWindowHandle = 30020, P_IsOffscreen = 30022, P_FrameworkId = 30024,
    P_IsExpandCollapse = 30028, P_IsInvoke = 30031, P_IsScroll = 30034, P_IsSelectionItem = 30036,
    P_IsText = 30040, P_IsToggle = 30041, P_IsValue = 30043, P_ValueValue = 30045;

int[] treeProps = [P_Bounds, P_ControlType, P_Name, P_IsKeyboardFocusable, P_IsEnabled, P_AutomationId,
    P_ClassName, P_IsOffscreen, P_FrameworkId, P_IsExpandCollapse, P_IsInvoke, P_IsScroll,
    P_IsSelectionItem, P_IsText, P_IsToggle, P_IsValue, P_ValueValue];

var controlTypeNames = new Dictionary<int, string>
{
    [50000] = "Button", [50001] = "Calendar", [50002] = "CheckBox", [50003] = "ComboBox", [50004] = "Edit",
    [50005] = "Hyperlink", [50006] = "Image", [50007] = "ListItem", [50008] = "List", [50009] = "Menu",
    [50010] = "MenuBar", [50011] = "MenuItem", [50012] = "ProgressBar", [50013] = "RadioButton",
    [50014] = "ScrollBar", [50015] = "Slider", [50016] = "Spinner", [50017] = "StatusBar", [50018] = "Tab",
    [50019] = "TabItem", [50020] = "Text", [50021] = "ToolBar", [50022] = "ToolTip", [50023] = "Tree",
    [50024] = "TreeItem", [50025] = "Custom", [50026] = "Group", [50027] = "Thumb", [50028] = "DataGrid",
    [50029] = "DataItem", [50030] = "Document", [50031] = "SplitButton", [50032] = "Window", [50033] = "Pane",
    [50034] = "Header", [50035] = "HeaderItem", [50036] = "Table", [50037] = "TitleBar", [50038] = "Separator",
    [50039] = "SemanticZoom", [50040] = "AppBar",
};

if (args.Length < 2)
{
    Console.Error.WriteLine("사용법: UiaProbe <출력폴더> <프로세스이름> [<프로세스이름> ...]");
    return 2;
}

var outDir = Path.GetFullPath(args[0]);
Directory.CreateDirectory(outDir);
var wanted = args.Skip(1).ToArray();

var uia = new CUIAutomation8();

// 1) 데스크톱 바로 아래(최상위 창)에서 대상 프로세스의 창을 찾는다.
var topReq = uia.CreateCacheRequest();
topReq.TreeScope = TreeScope.TreeScope_Children;
topReq.AutomationElementMode = AutomationElementMode.AutomationElementMode_None;
foreach (var p in new[] { P_ProcessId, P_Name, P_ClassName, P_NativeWindowHandle }) topReq.AddProperty(p);
var root = uia.GetRootElementBuildCache(topReq);
var tops = root.GetCachedChildren();

var targets = new List<(string proc, int pid, string title, string cls, IntPtr hwnd)>();
for (int i = 0; i < tops.Length; i++)
{
    var w = tops.GetElement(i);
    int pid = (int)w.GetCachedPropertyValue(P_ProcessId);
    string procName;
    try { procName = Process.GetProcessById(pid).ProcessName; } catch (ArgumentException) { continue; }
    var match = wanted.FirstOrDefault(n => string.Equals(n, procName, StringComparison.OrdinalIgnoreCase));
    if (match is null) continue;
    var hwnd = new IntPtr((int)w.GetCachedPropertyValue(P_NativeWindowHandle));
    var title = (string)w.GetCachedPropertyValue(P_Name) ?? "";
    var cls = (string)w.GetCachedPropertyValue(P_ClassName) ?? "";
    // 탐색기 프로세스는 작업표시줄·바탕화면도 소유하므로 파일 탐색기 창만 남긴다.
    if (procName.Equals("explorer", StringComparison.OrdinalIgnoreCase) && cls != "CabinetWClass") continue;
    if (hwnd == IntPtr.Zero) continue;
    targets.Add((procName, pid, title, cls, hwnd));
}

if (targets.Count == 0)
{
    Console.Error.WriteLine($"대상 창을 찾지 못함: {string.Join(", ", wanted)}");
    return 1;
}

// 2) 창마다 서브트리 전체를 한 번의 캐시 요청으로 가져온다(실제 에이전트가 쓸 가장 빠른 방식).
var subReq = uia.CreateCacheRequest();
subReq.TreeScope = TreeScope.TreeScope_Subtree;
subReq.TreeFilter = uia.ControlViewCondition;
subReq.AutomationElementMode = AutomationElementMode.AutomationElementMode_None;
foreach (var p in treeProps) subReq.AddProperty(p);

var summaries = new JsonArray();
foreach (var t in targets)
{
    var passMs = new List<double>();
    IUIAutomationElement? el = null;
    // Chromium/Electron은 첫 UIA 질의를 받고 나서야 접근성 트리를 채우는 경우가 있어 여러 번 읽는다.
    for (int pass = 0; pass < 3; pass++)
    {
        var sw = Stopwatch.StartNew();
        el = uia.ElementFromHandleBuildCache(t.hwnd, subReq);
        sw.Stop();
        passMs.Add(Math.Round(sw.Elapsed.TotalMilliseconds, 1));
        if (pass < 2) Thread.Sleep(1500);
    }

    var stats = new Stats();
    var tree = Walk(el!, 0, stats);

    var safe = string.Concat($"{t.proc}_{t.hwnd:X}".Select(c => char.IsLetterOrDigit(c) || c == '_' ? c : '_'));
    File.WriteAllText(Path.Combine(outDir, safe + ".tree.json"),
        tree.ToJsonString(new JsonSerializerOptions { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));

    var summary = new JsonObject
    {
        ["process"] = t.proc,
        ["windowTitle"] = t.title,
        ["windowClass"] = t.cls,
        ["treeFile"] = safe + ".tree.json",
        ["fetchMsPerPass"] = new JsonArray(passMs.Select(x => (JsonNode)x).ToArray()),
        ["elements"] = stats.Total,
        ["maxDepth"] = stats.MaxDepth,
        ["onscreen"] = stats.Onscreen,
        ["named"] = stats.Named,
        ["actionable"] = stats.Actionable,
        ["actionableNamed"] = stats.ActionableNamed,
        ["editable"] = stats.Editable,
        ["textBearing"] = stats.TextBearing,
        ["frameworks"] = new JsonObject(stats.Frameworks.OrderByDescending(kv => kv.Value)
            .Select(kv => KeyValuePair.Create(kv.Key, (JsonNode?)kv.Value))),
        ["controlTypes"] = new JsonObject(stats.Types.OrderByDescending(kv => kv.Value)
            .Select(kv => KeyValuePair.Create(kv.Key, (JsonNode?)kv.Value))),
        ["unlabeledActionableSample"] = new JsonArray(stats.UnlabeledSample.Select(s => (JsonNode)s).ToArray()),
    };
    summaries.Add(summary);

    double Pct(int n) => stats.Total == 0 ? 0 : Math.Round(100.0 * n / stats.Total, 1);
    double PctOf(int n, int d) => d == 0 ? 0 : Math.Round(100.0 * n / d, 1);
    Console.WriteLine($"[{t.proc}] \"{t.title}\" ({t.cls})");
    Console.WriteLine($"  읽기(ms): {string.Join(" / ", passMs)}  요소 {stats.Total}개, 깊이 {stats.MaxDepth}, 화면표시 {Pct(stats.Onscreen)}%");
    Console.WriteLine($"  이름있음 {Pct(stats.Named)}%  조작가능 {stats.Actionable}개(그중 이름있음 {PctOf(stats.ActionableNamed, stats.Actionable)}%)  입력칸 {stats.Editable}  텍스트 {stats.TextBearing}");
    Console.WriteLine($"  프레임워크: {string.Join(", ", stats.Frameworks.Select(kv => $"{kv.Key}={kv.Value}"))}");
}

File.WriteAllText(Path.Combine(outDir, "summary.json"),
    summaries.ToJsonString(new JsonSerializerOptions { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
Console.WriteLine($"출력: {outDir}");
return 0;

JsonObject Walk(IUIAutomationElement e, int depth, Stats s)
{
    int ct = (int)e.GetCachedPropertyValue(P_ControlType);
    string type = controlTypeNames.TryGetValue(ct, out var tn) ? tn : ct.ToString();
    string name = (e.GetCachedPropertyValue(P_Name) as string) ?? "";
    string aid = (e.GetCachedPropertyValue(P_AutomationId) as string) ?? "";
    string cls = (e.GetCachedPropertyValue(P_ClassName) as string) ?? "";
    string fw = (e.GetCachedPropertyValue(P_FrameworkId) as string) ?? "";
    bool offscreen = e.GetCachedPropertyValue(P_IsOffscreen) is true;
    bool enabled = e.GetCachedPropertyValue(P_IsEnabled) is true;
    bool invoke = e.GetCachedPropertyValue(P_IsInvoke) is true;
    bool value = e.GetCachedPropertyValue(P_IsValue) is true;
    bool toggle = e.GetCachedPropertyValue(P_IsToggle) is true;
    bool expand = e.GetCachedPropertyValue(P_IsExpandCollapse) is true;
    bool selItem = e.GetCachedPropertyValue(P_IsSelectionItem) is true;
    bool scroll = e.GetCachedPropertyValue(P_IsScroll) is true;
    bool text = e.GetCachedPropertyValue(P_IsText) is true;
    string val = (e.GetCachedPropertyValue(P_ValueValue) as string) ?? "";
    var rect = e.GetCachedPropertyValue(P_Bounds) as double[];

    s.Total++;
    s.MaxDepth = Math.Max(s.MaxDepth, depth);
    if (!offscreen) s.Onscreen++;
    if (name.Trim().Length > 0) s.Named++;
    bool actionable = invoke || toggle || expand || selItem || (value && type is "Edit" or "ComboBox");
    if (actionable)
    {
        s.Actionable++;
        if (name.Trim().Length > 0) s.ActionableNamed++;
        else if (s.UnlabeledSample.Count < 15) s.UnlabeledSample.Add($"{type} aid='{aid}' cls='{cls}'");
    }
    if (type is "Edit" || (type is "Document" && value)) s.Editable++;
    if ((type is "Text" or "Document" && name.Trim().Length > 0) || text) s.TextBearing++;
    s.Types[type] = s.Types.GetValueOrDefault(type) + 1;
    if (fw.Length > 0) s.Frameworks[fw] = s.Frameworks.GetValueOrDefault(fw) + 1;

    var patterns = new List<string>();
    if (invoke) patterns.Add("Invoke");
    if (value) patterns.Add("Value");
    if (toggle) patterns.Add("Toggle");
    if (expand) patterns.Add("ExpandCollapse");
    if (selItem) patterns.Add("SelectionItem");
    if (scroll) patterns.Add("Scroll");
    if (text) patterns.Add("Text");

    var node = new JsonObject { ["type"] = type };
    if (name.Length > 0) node["name"] = name.Length > 200 ? name[..200] + "…" : name;
    if (aid.Length > 0) node["aid"] = aid;
    if (cls.Length > 0) node["cls"] = cls;
    if (val.Length > 0) node["value"] = val.Length > 200 ? val[..200] + "…" : val;
    if (rect is { Length: 4 }) node["rect"] = new JsonArray(rect.Select(d => (JsonNode)Math.Round(d)).ToArray());
    if (offscreen) node["offscreen"] = true;
    if (!enabled) node["disabled"] = true;
    if (patterns.Count > 0) node["patterns"] = new JsonArray(patterns.Select(p => (JsonNode)p).ToArray());

    var kids = e.GetCachedChildren();
    if (kids is not null && kids.Length > 0)
    {
        var arr = new JsonArray();
        for (int i = 0; i < kids.Length; i++) arr.Add(Walk(kids.GetElement(i), depth + 1, s));
        node["children"] = arr;
    }
    return node;
}

class Stats
{
    public int Total, MaxDepth, Onscreen, Named, Actionable, ActionableNamed, Editable, TextBearing;
    public Dictionary<string, int> Types = new();
    public Dictionary<string, int> Frameworks = new();
    public List<string> UnlabeledSample = new();
}
