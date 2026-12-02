using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using Interop.UIAutomationClient;

namespace RemoteDesk.Agent;

public sealed record WindowInfo(long Hwnd, string Title, string Process, bool Minimized, bool Elevated);

public sealed record Snapshot(string Hash, string Json);

public sealed record ActRequest(string Action, string? Id, string? Value, bool Replace = false, bool Submit = false);

public sealed record ActResult(bool Ok, string? Error = null, bool Pending = false);

/// <summary>
/// UI Automation으로 창 목록·창 트리를 읽고, 휴대폰에서 온 동작을 해당 요소에 실행한다.
/// UIA 호출은 한 번에 하나만 하도록 잠근다(트리 읽기와 요소 색인 교체가 섞이지 않게).
/// </summary>
public sealed class UiaService
{
    // 속성 ID (UIAutomationClient.h)
    const int P_RuntimeId = 30000, P_Bounds = 30001, P_ControlType = 30003,
        P_LocalizedControlType = 30004, P_Name = 30005, P_HasKeyboardFocus = 30008, P_IsEnabled = 30010,
        P_AutomationId = 30011, P_ClassName = 30012, P_IsOffscreen = 30022,
        P_IsExpandCollapse = 30028, P_IsInvoke = 30031, P_IsScroll = 30034, P_IsSelectionItem = 30036,
        P_IsText = 30040, P_IsToggle = 30041, P_IsValue = 30043, P_ValueValue = 30045, P_ValueIsReadOnly = 30046,
        P_VerticalScrollPercent = 30055, P_VerticallyScrollable = 30058, P_ExpandCollapseState = 30070,
        P_SelectionItemIsSelected = 30079, P_ToggleState = 30086, P_IsLegacy = 30090;

    // 패턴 ID
    const int PT_Invoke = 10000, PT_Value = 10002, PT_Scroll = 10004, PT_ExpandCollapse = 10005,
        PT_SelectionItem = 10010, PT_Text = 10014, PT_Toggle = 10015, PT_Legacy = 10018;

    // 본문 글자를 Text 패턴으로만 내놓는 요소(터미널·메모장 등)에서 읽어 올 최대 글자 수
    const int MaxVisibleText = 8000;

    // 휴대폰으로 보낼 요소 수 상한. 측정한 큰 창(모아 785개, Notion 캘린더 1,048개)보다 넉넉하게 잡되,
    // 이보다 큰 창은 앞쪽(문서 순서)만 보내 JSON 크기와 휴대폰 렌더링 부하를 묶어 둔다.
    // UIA에서 트리를 가져오는 시간 자체는 줄지 않는다(캐시 요청 한 번으로 전체를 받기 때문).
    public const int MaxNodes = 2500;

    static readonly Dictionary<int, string> TypeNames = new()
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

    // 휴대폰에서 다시 그릴 필요가 없는 요소(스크롤 막대·툴팁 등)는 하위 트리째 뺀다.
    static readonly HashSet<string> Dropped = ["ScrollBar", "Thumb", "ToolTip", "Separator"];

    static readonly string[] TopLevelNoise = ["Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Progman", "WorkerW"];

    static readonly JsonSerializerOptions JsonOpts = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    readonly CUIAutomation8 _uia = new();
    readonly object _gate = new();
    readonly IUIAutomationCacheRequest _treeReq;
    readonly Dictionary<long, Dictionary<string, IUIAutomationElement>> _index = new();
    readonly int _ownPid = Environment.ProcessId;
    // 에이전트가 읽으려고 최소화를 풀어 준 창. 휴대폰이 그 창에서 나가면 다시 최소화한다.
    readonly HashSet<long> _restoredByAgent = new();

    public UiaService()
    {
        _treeReq = _uia.CreateCacheRequest();
        _treeReq.TreeScope = TreeScope.TreeScope_Subtree;
        _treeReq.TreeFilter = _uia.ControlViewCondition;
        // 동작을 실행하려면 요소 참조가 살아 있어야 하므로 Full 모드로 캐시한다.
        _treeReq.AutomationElementMode = AutomationElementMode.AutomationElementMode_Full;
        foreach (var p in new[]
                 {
                     P_RuntimeId, P_Bounds, P_ControlType, P_LocalizedControlType, P_Name, P_HasKeyboardFocus,
                     P_IsEnabled, P_AutomationId, P_ClassName, P_IsOffscreen, P_IsExpandCollapse, P_IsInvoke,
                     P_IsScroll, P_IsSelectionItem, P_IsText, P_IsToggle, P_IsValue, P_ValueValue, P_ValueIsReadOnly,
                     P_VerticalScrollPercent, P_VerticallyScrollable, P_ExpandCollapseState,
                     P_SelectionItemIsSelected, P_ToggleState, P_IsLegacy,
                 })
            _treeReq.AddProperty(p);
    }

    public List<WindowInfo> ListWindows()
    {
        lock (_gate)
        {
            var result = new List<WindowInfo>();
            var procNames = new Dictionary<int, string>();
            foreach (var (hwnd, title, cls) in Native.TopLevelWindows())
            {
                int pid = Native.ProcessIdOf(hwnd);
                if (pid == 0 || pid == _ownPid || TopLevelNoise.Contains(cls)) continue;
                if (!procNames.TryGetValue(pid, out var proc))
                {
                    try { proc = Process.GetProcessById(pid).ProcessName; }
                    catch (ArgumentException) { continue; }
                    procNames[pid] = proc;
                }
                if (proc.Equals("TextInputHost", StringComparison.OrdinalIgnoreCase)) continue;
                result.Add(new WindowInfo(hwnd.ToInt64(), title, proc, Native.Minimized(hwnd), Native.IsElevated(pid)));
            }
            return result;
        }
    }

    /// <summary>창 하나의 트리를 읽어 휴대폰용 JSON으로 만든다. 창이 없으면 null.</summary>
    public Snapshot? Read(long hwnd)
    {
        lock (_gate)
        {
            var h = new IntPtr(hwnd);
            if (!Native.Exists(h)) { _index.Remove(hwnd); _restoredByAgent.Remove(hwnd); return null; }
            bool restored = false;
            if (Native.Minimized(h))
            {
                Native.RestoreWithoutActivating(h);
                Thread.Sleep(500);
                restored = true;
                _restoredByAgent.Add(hwnd);
            }
            var el = _uia.ElementFromHandleBuildCache(h, _treeReq);
            var ids = new Dictionary<string, IUIAutomationElement>();
            var budget = new NodeBudget(MaxNodes);
            var root = Build(el, ids, 0, budget) ?? new JsonObject { ["t"] = "Window" };
            _index[hwnd] = ids;
            var rootJson = root.ToJsonString(JsonOpts);
            var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(rootJson)))[..16];
            var json = $"{{\"hwnd\":{hwnd},\"hash\":\"{hash}\",\"restored\":{Bool(restored)},\"truncated\":{Bool(budget.Truncated)},\"nodes\":{budget.Used},\"root\":{rootJson}}}";
            return new Snapshot(hash, json);
        }
    }

    static string Bool(bool b) => b ? "true" : "false";

    /// <summary>한 번 읽을 때 만들 수 있는 노드 수. 다 쓰면 나머지는 버리고 잘렸다고 표시한다.</summary>
    sealed class NodeBudget(int max)
    {
        public int Used { get; private set; }
        public bool Truncated { get; private set; }

        public bool Take()
        {
            if (Used >= max) { Truncated = true; return false; }
            Used++;
            return true;
        }

        public void Cut() => Truncated = true;
    }

    JsonObject? Build(IUIAutomationElement e, Dictionary<string, IUIAutomationElement> ids, int depth, NodeBudget budget)
    {
        if (depth > 120) { budget.Cut(); return null; }
        int ct = e.GetCachedPropertyValue(P_ControlType) is int c ? c : 0;
        var type = TypeNames.TryGetValue(ct, out var tn) ? tn : "Custom";
        if (Dropped.Contains(type)) return null;
        if (!budget.Take()) return null;

        var node = new JsonObject();
        if (e.GetCachedPropertyValue(P_RuntimeId) is int[] rid)
        {
            var id = string.Join('.', rid);
            node["id"] = id;
            ids[id] = e;
        }
        node["t"] = type;
        Str(node, "n", e.GetCachedPropertyValue(P_Name));
        Str(node, "aid", e.GetCachedPropertyValue(P_AutomationId));
        Str(node, "cls", e.GetCachedPropertyValue(P_ClassName));
        if (type is "Text" or "Group") Str(node, "lt", e.GetCachedPropertyValue(P_LocalizedControlType));
        if (e.GetCachedPropertyValue(P_Bounds) is double[] { Length: 4 } r)
            node["r"] = new JsonArray((JsonNode)(int)r[0], (int)r[1], (int)r[2], (int)r[3]);

        var actions = new JsonArray();
        var state = new JsonObject();
        if (Is(e, P_IsInvoke)) actions.Add("invoke");
        if (Is(e, P_IsToggle))
        {
            actions.Add("toggle");
            if (e.GetCachedPropertyValue(P_ToggleState) is int ts) state["tog"] = ts;
        }
        if (Is(e, P_IsSelectionItem))
        {
            actions.Add("select");
            if (Is(e, P_SelectionItemIsSelected)) state["sel"] = true;
        }
        if (Is(e, P_IsExpandCollapse))
        {
            actions.Add("expand");
            if (e.GetCachedPropertyValue(P_ExpandCollapseState) is int es) state["exp"] = es; // 0 접힘 1 펼침 2 일부 3 잎
        }
        if (Is(e, P_IsValue))
        {
            actions.Add("value");
            Str(node, "v", e.GetCachedPropertyValue(P_ValueValue), 2000);
            if (Is(e, P_ValueIsReadOnly)) state["ro"] = true;
        }
        if (Is(e, P_IsScroll))
        {
            actions.Add("scroll");
            if (Is(e, P_VerticallyScrollable) && e.GetCachedPropertyValue(P_VerticalScrollPercent) is double vp)
                state["vs"] = Math.Round(vp, 1);
        }
        if (Is(e, P_IsLegacy)) actions.Add("default");
        if (actions.Count > 0) node["a"] = actions;
        if (Is(e, P_HasKeyboardFocus)) state["foc"] = true;
        if (e.GetCachedPropertyValue(P_IsEnabled) is false) state["dis"] = true;
        if (Is(e, P_IsOffscreen)) state["off"] = true;
        if (state.Count > 0) node["s"] = state;

        var kids = e.GetCachedChildren();
        var arr = new JsonArray();
        for (int i = 0; i < (kids?.Length ?? 0); i++)
            if (Build(kids!.GetElement(i), ids, depth + 1, budget) is { } child) arr.Add(child);
        if (arr.Count > 0) node["c"] = arr;
        // 남은 자식이 없고(스크롤 막대만 있던 경우 포함) Value도 없는 본문(터미널 화면, 일부 편집기)은
        // 화면에 보이는 범위의 글자를 Text 패턴으로 읽는다.
        else if (Is(e, P_IsText) && !node.ContainsKey("v") && type is "Text" or "Document" or "Edit" or "Custom" or "Pane")
        {
            Str(node, "txt", VisibleText(e), MaxVisibleText);
        }
        return node;
    }

    static string? VisibleText(IUIAutomationElement e)
    {
        try
        {
            if (e.GetCurrentPattern(PT_Text) is not IUIAutomationTextPattern tp) return null;
            var ranges = tp.GetVisibleRanges();
            if (ranges is null || ranges.Length == 0) return null;
            var sb = new StringBuilder();
            for (int i = 0; i < ranges.Length && sb.Length < MaxVisibleText; i++)
                sb.Append(ranges.GetElement(i).GetText(MaxVisibleText - sb.Length));
            // 터미널은 줄 끝을 공백으로 채우므로 줄마다 오른쪽 공백을 지운다.
            var lines = sb.ToString().Replace("\r\n", "\n").Split('\n').Select(l => l.TrimEnd());
            return string.Join('\n', lines).TrimEnd();
        }
        catch (Exception ex) when (ex is COMException or NotImplementedException or InvalidCastException)
        {
            // 본문 글자는 보조 정보다. Text 패턴을 제대로 구현하지 않은 앱(E_NOTIMPL 등)이 있어도 트리 읽기는 계속한다.
            return null;
        }
    }

    static bool Is(IUIAutomationElement e, int prop) => e.GetCachedPropertyValue(prop) is true;

    static void Str(JsonObject node, string key, object? value, int max = 500)
    {
        if (value is not string s) return;
        // 탐색기 날짜 칸 등에 섞여 오는 방향 제어 문자를 지운다.
        s = s.Replace("‎", "").Replace("‏", "").Replace("‪", "").Replace("‬", "");
        if (s.Length == 0) return;
        if (s.Length > max)
        {
            // 서로게이트 쌍(이모지 등)을 반으로 자르면 JSON 직렬화가 실패하므로 쌍 경계에서 자른다.
            int cut = char.IsHighSurrogate(s[max - 1]) ? max - 1 : max;
            s = s[..cut] + "…";
        }
        node[key] = s;
    }

    /// <summary>
    /// 휴대폰이 그 창에서 나갈 때 부른다. 에이전트가 최소화를 풀었던 창이면 다시 최소화해 PC 화면을 원래대로 둔다.
    /// 그 사이 PC에서 그 창을 쓰고 있으면(맨 앞) 사용자가 쓰는 중으로 보고 그대로 둔다. 다시 최소화했으면 true.
    /// </summary>
    public bool Release(long hwnd)
    {
        lock (_gate)
        {
            if (!_restoredByAgent.Remove(hwnd)) return false;
            var h = new IntPtr(hwnd);
            if (!Native.Exists(h) || Native.Minimized(h) || Native.IsForeground(h)) return false;
            Native.MinimizeWithoutActivating(h);
            return true;
        }
    }

    /// <summary>동작 기록용: 창 제목과 프로세스 이름.</summary>
    public static string DescribeWindow(long hwnd)
    {
        var h = new IntPtr(hwnd);
        string proc;
        try { proc = Process.GetProcessById(Native.ProcessIdOf(h)).ProcessName; }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException) { proc = "?"; }
        return $"\"{AuditLog.Clip(Native.WindowText(h), 60)}\" [{proc}]";
    }

    /// <summary>동작 기록용: 마지막으로 읽은 트리에서 그 요소의 종류와 이름.</summary>
    public string DescribeTarget(long hwnd, string? id)
    {
        if (id is null) return "(창 전체)";
        lock (_gate)
        {
            if (!_index.TryGetValue(hwnd, out var ids) || !ids.TryGetValue(id, out var el)) return "(사라진 요소)";
            try
            {
                int ct = el.GetCachedPropertyValue(P_ControlType) is int c ? c : 0;
                var type = TypeNames.GetValueOrDefault(ct, "Custom");
                return el.GetCachedPropertyValue(P_Name) is string { Length: > 0 } name ? $"{type} \"{AuditLog.Clip(name, 60)}\"" : type;
            }
            catch (COMException) { return "(읽을 수 없는 요소)"; }
        }
    }

    /// <summary>
    /// 동작을 실행한다. 모달 대화상자를 띄우는 버튼은 Invoke가 대화상자가 닫힐 때까지 돌아오지 않을 수 있어,
    /// 일정 시간 안에 끝나지 않으면 "요청함(Pending)"으로 응답한다.
    /// </summary>
    public ActResult Act(long hwnd, ActRequest req)
    {
        IUIAutomationElement? el = null;
        lock (_gate)
        {
            if (!Native.Exists(new IntPtr(hwnd))) return new(false, "창이 닫혔습니다.");
            if (req.Id is not null)
            {
                if (!_index.TryGetValue(hwnd, out var ids) || !ids.TryGetValue(req.Id, out el))
                    return new(false, "그 요소가 화면에서 사라졌습니다. 화면을 새로 읽었으니 다시 눌러 주세요.");
            }
        }

        var task = Task.Run(() => Execute(new IntPtr(hwnd), el, req));
        try
        {
            if (!task.Wait(TimeSpan.FromSeconds(3))) return new(true, Pending: true);
            return task.Result;
        }
        catch (AggregateException ex)
        {
            var inner = ex.InnerException ?? ex;
            return inner switch
            {
                COMException com => new(false, $"PC 앱이 동작을 거부했습니다 (0x{com.HResult:X8})."),
                ArgumentException or InvalidOperationException => new(false, inner.Message),
                _ => throw inner,
            };
        }
    }

    ActResult Execute(IntPtr hwnd, IUIAutomationElement? el, ActRequest req)
    {
        T Pattern<T>(int id, string what) where T : class =>
            (el ?? throw new ArgumentException("대상 요소가 필요합니다.")).GetCurrentPattern(id) as T
            ?? throw new InvalidOperationException($"이 요소는 '{what}' 동작을 지원하지 않습니다.");

        switch (req.Action)
        {
            case "invoke":
                Pattern<IUIAutomationInvokePattern>(PT_Invoke, "누르기").Invoke();
                break;
            case "toggle":
                Pattern<IUIAutomationTogglePattern>(PT_Toggle, "켜기/끄기").Toggle();
                break;
            case "select":
                Pattern<IUIAutomationSelectionItemPattern>(PT_SelectionItem, "선택").Select();
                break;
            case "expand":
                Pattern<IUIAutomationExpandCollapsePattern>(PT_ExpandCollapse, "펼치기").Expand();
                break;
            case "collapse":
                Pattern<IUIAutomationExpandCollapsePattern>(PT_ExpandCollapse, "접기").Collapse();
                break;
            case "setValue":
                Pattern<IUIAutomationValuePattern>(PT_Value, "값 입력").SetValue(req.Value ?? "");
                break;
            case "default":
                DoDefault(el ?? throw new ArgumentException("대상 요소가 필요합니다."));
                break;
            case "focus":
                (el ?? throw new ArgumentException("대상 요소가 필요합니다.")).SetFocus();
                break;
            case "scroll":
                var amount = req.Value switch
                {
                    "up" => ScrollAmount.ScrollAmount_LargeDecrement,
                    "down" => ScrollAmount.ScrollAmount_LargeIncrement,
                    _ => throw new ArgumentException("스크롤 방향은 up 또는 down입니다."),
                };
                Pattern<IUIAutomationScrollPattern>(PT_Scroll, "스크롤").Scroll(ScrollAmount.ScrollAmount_NoAmount, amount);
                break;
            case "type":
                TypeInto(hwnd, el, req.Value ?? "", req.Replace, req.Submit);
                break;
            case "key":
                var chord = req.Value ?? throw new ArgumentException("보낼 키가 없습니다.");
                PrepareKeyboard(hwnd, el);
                SendKeysChecked(hwnd, () => Native.SendChord(hwnd, chord));
                break;
            default:
                throw new ArgumentException($"알 수 없는 동작: {req.Action}");
        }
        return new(true);
    }

    /// <summary>
    /// 입력칸에 글자를 넣는다. 키 입력은 처리되는 순간의 전면 창으로 가기 때문에, 입력 도중 다른 앱이 앞으로 나오면
    /// 그 앱에 글자가 들어갈 수 있다. 그래서 가능하면 UIA Value로 값을 직접 넣고, 키보드는 제출(Enter)에만 쓴다.
    /// </summary>
    void TypeInto(IntPtr hwnd, IUIAutomationElement? el, string text, bool replace, bool submit)
    {
        // 대상이 지정되지 않았으면(예: 이름 바꾸기 상자처럼 방금 나타난 칸) 그 창 안에서 포커스를 가진 요소를 쓴다.
        if (el is null)
        {
            try
            {
                var focused = _uia.GetFocusedElement();
                if (focused?.CurrentProcessId == Native.ProcessIdOf(hwnd)) el = focused;
            }
            catch (COMException) { /* 포커스 요소를 못 읽으면 키 입력 경로로 간다 */ }
        }
        if (el is not null && el.GetCurrentPattern(PT_Value) is IUIAutomationValuePattern vp && vp.CurrentIsReadOnly == 0)
        {
            // 포커스를 먼저 옮긴다(탐색기 주소 표시줄은 포커스를 받아야 편집 모드가 되고, 그때 값이 현재 경로로 바뀐다).
            if (submit) PrepareKeyboard(hwnd, el); else el.SetFocus();
            var current = replace ? "" : vp.CurrentValue ?? "";
            vp.SetValue(current + text);
            if (vp.CurrentValue == current + text)
            {
                if (submit) SendKeysChecked(hwnd, () => Native.SendChord(hwnd, "Enter"));
                return;
            }
            // 값이 반영되지 않는 입력칸(일부 웹 편집기)은 아래 키 입력으로 넘어간다.
        }
        PrepareKeyboard(hwnd, el);
        SendKeysChecked(hwnd, () =>
        {
            if (replace) Native.SendChord(hwnd, "Ctrl+A");
            Native.TypeText(hwnd, text);
            if (submit) Native.SendChord(hwnd, "Enter");
        });
    }

    /// <summary>키를 보낸 뒤에도 대상 창이 전면인지 확인한다. 도중에 바뀌었으면 사실대로 알린다.</summary>
    static void SendKeysChecked(IntPtr hwnd, Action send)
    {
        send();
        Thread.Sleep(80);
        if (!Native.IsForeground(hwnd))
            throw new InvalidOperationException("입력하는 도중에 PC에서 다른 창이 앞으로 나왔습니다. 일부 글자가 그 창에 들어갔을 수 있으니 PC 화면을 확인해 주세요.");
    }

    /// <summary>
    /// 키 입력 전에 창을 전면으로 가져오고, 요소가 주어지면 키보드 포커스가 그 창의 프로세스 안으로
    /// 실제로 옮겨질 때까지 기다린다. 확인되지 않으면 키를 보내지 않는다.
    /// </summary>
    void PrepareKeyboard(IntPtr hwnd, IUIAutomationElement? el)
    {
        if (!Native.BringToFront(hwnd))
            throw new InvalidOperationException(Native.ElevatedForegroundNotice() ?? "PC에서 이 창을 앞으로 가져오지 못해 키 입력을 보내지 않았습니다.");
        if (el is null) { Thread.Sleep(60); return; }
        el.SetFocus();
        int pid = Native.ProcessIdOf(hwnd);
        for (int i = 0; i < 12; i++)
        {
            try
            {
                if (_uia.GetFocusedElement()?.CurrentProcessId == pid) return;
            }
            catch (COMException) { /* 포커스가 옮겨 가는 중이면 잠시 실패할 수 있다 */ }
            Thread.Sleep(50);
        }
        throw new InvalidOperationException("입력칸으로 포커스를 옮기지 못해 키 입력을 보내지 않았습니다.");
    }

    /// <summary>요소가 지원하는 가장 자연스러운 "누르기"를 고른다.</summary>
    static void DoDefault(IUIAutomationElement el)
    {
        if (el.GetCurrentPattern(PT_Invoke) is IUIAutomationInvokePattern inv) { inv.Invoke(); return; }
        if (el.GetCurrentPattern(PT_Toggle) is IUIAutomationTogglePattern tog) { tog.Toggle(); return; }
        if (el.GetCurrentPattern(PT_SelectionItem) is IUIAutomationSelectionItemPattern sel) { sel.Select(); return; }
        if (el.GetCurrentPattern(PT_ExpandCollapse) is IUIAutomationExpandCollapsePattern ec)
        {
            if (ec.CurrentExpandCollapseState == ExpandCollapseState.ExpandCollapseState_Expanded) ec.Collapse();
            else ec.Expand();
            return;
        }
        if (el.GetCurrentPattern(PT_Legacy) is IUIAutomationLegacyIAccessiblePattern legacy) { legacy.DoDefaultAction(); return; }
        throw new InvalidOperationException("이 요소에는 누를 수 있는 동작이 없습니다.");
    }
}
