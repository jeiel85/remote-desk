using System.Runtime.InteropServices;

namespace RemoteDesk.Agent;

/// <summary>창 상태 확인·전면화와 키보드 입력 주입에 쓰는 Win32 호출.</summary>
static class Native
{
    const int SW_RESTORE = 9, SW_SHOWNOACTIVATE = 4, SW_SHOWMINNOACTIVE = 7;
    const int DWMWA_CLOAKED = 14;
    const uint INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004, KEYEVENTF_EXTENDEDKEY = 0x0001;

    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    const uint GA_ROOT = 2, GA_ROOTOWNER = 3;
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public InputUnion u; }

    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int cls, out int info, int len, out int ret);
    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, TOKEN_QUERY = 0x0008;
    const int TokenElevation = 20;

    delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
    const uint GW_OWNER = 4;
    const int GWL_EXSTYLE = -20;
    const long WS_EX_TOOLWINDOW = 0x80;

    /// <summary>
    /// Alt+Tab에 나오는 것과 같은 기준의 최상위 창 목록. UIA의 데스크톱 자식 목록은 관리자 권한 창을 빠뜨리므로 Win32로 만든다.
    /// </summary>
    public static List<(IntPtr Hwnd, string Title, string Class)> TopLevelWindows()
    {
        var list = new List<(IntPtr, string, string)>();
        EnumWindows((h, _) =>
        {
            if (!IsWindowVisible(h) || Cloaked(h) || GetWindow(h, GW_OWNER) != IntPtr.Zero) return true;
            if ((GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64() & WS_EX_TOOLWINDOW) != 0) return true;
            var title = WindowText(h);
            if (title.Length == 0) return true;
            var cls = new System.Text.StringBuilder(256);
            GetClassName(h, cls, cls.Capacity);
            list.Add((h, title, cls.ToString()));
            return true;
        }, IntPtr.Zero);
        return list;
    }

    public static string WindowText(IntPtr h)
    {
        var sb = new System.Text.StringBuilder(512);
        GetWindowText(h, sb, sb.Capacity);
        return sb.ToString().Trim();
    }

    /// <summary>
    /// 그 프로세스가 관리자 권한으로 실행 중인지. 일반 권한 에이전트는 이런 창을 읽거나 조작할 수 없다(UIPI).
    /// 토큰을 열 수 없으면 더 높은 권한으로 도는 것으로 본다.
    /// </summary>
    public static bool IsElevated(int pid)
    {
        var proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (proc == IntPtr.Zero) return true;
        try
        {
            if (!OpenProcessToken(proc, TOKEN_QUERY, out var token)) return true;
            try { return GetTokenInformation(token, TokenElevation, out var elevated, sizeof(int), out _) && elevated != 0; }
            finally { CloseHandle(token); }
        }
        finally { CloseHandle(proc); }
    }

    /// <summary>
    /// 지금 맨 앞 창이 관리자 권한(또는 그보다 높은 권한) 프로세스라 일반 권한 에이전트의 전면화·키 입력이
    /// Windows(UIPI)에 막히는 상황이면 사용자에게 보여 줄 안내를, 아니면 null을 돌려준다.
    /// </summary>
    public static string? ElevatedForegroundNotice()
    {
        if (IsElevated(Environment.ProcessId)) return null; // 에이전트 자신이 관리자 권한이면 막히지 않는다
        var fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return null;
        int pid = ProcessIdOf(fg);
        if (pid == 0 || !IsElevated(pid)) return null;
        var title = WindowText(fg);
        return $"PC 맨 앞에 관리자 권한 창{(title.Length > 0 ? $"({title})" : "")}이 있어 Windows가 키 입력을 막습니다. PC에서 그 창을 최소화하거나 닫은 뒤 다시 시도해 주세요.";
    }

    public static bool Exists(IntPtr h) => IsWindow(h);
    public static bool Minimized(IntPtr h) => IsIconic(h);
    public static bool Visible(IntPtr h) => IsWindowVisible(h);

    /// <summary>다른 가상 데스크톱에 있거나 일시 중단된 UWP 창처럼 화면에 없는 창인지.</summary>
    public static bool Cloaked(IntPtr h) => DwmGetWindowAttribute(h, DWMWA_CLOAKED, out var v, sizeof(int)) == 0 && v != 0;

    /// <summary>최소화된 창은 UI 트리를 거의 내놓지 않으므로, 포커스를 뺏지 않고 복원한다.</summary>
    public static void RestoreWithoutActivating(IntPtr h) => ShowWindow(h, SW_SHOWNOACTIVATE);

    /// <summary>복원했던 창을 포커스를 건드리지 않고 다시 최소화한다.</summary>
    public static void MinimizeWithoutActivating(IntPtr h) => ShowWindow(h, SW_SHOWMINNOACTIVE);

    /// <summary>지금 전면 창이 h 자신이거나 h가 소유한 창(대화상자·이름 바꾸기 상자 등)인지.</summary>
    public static bool IsForeground(IntPtr h)
    {
        var fg = GetForegroundWindow();
        return fg == h || GetAncestor(fg, GA_ROOT) == h || GetAncestor(fg, GA_ROOTOWNER) == h;
    }

    public static int ProcessIdOf(IntPtr h)
    {
        GetWindowThreadProcessId(h, out var pid);
        return (int)pid;
    }

    /// <summary>
    /// 키 입력을 받을 수 있도록 창을 맨 앞으로 가져오고, 실제로 전면이 될 때까지 기다린다.
    /// SetForegroundWindow는 비동기로 처리되므로 바로 키를 보내면 이전 전면 창으로 들어갈 수 있다.
    /// </summary>
    public static bool BringToFront(IntPtr h)
    {
        if (IsIconic(h)) ShowWindow(h, SW_RESTORE);
        if (IsForeground(h)) return true;
        RequestForeground(h);
        for (int i = 0; i < 20 && !IsForeground(h); i++) Thread.Sleep(50);
        return IsForeground(h);
    }

    static void RequestForeground(IntPtr h)
    {
        var fg = GetForegroundWindow();
        // 백그라운드 프로세스의 SetForegroundWindow는 막히므로, 현재 전면 창의 입력 큐에 잠시 붙어서 넘긴다.
        uint fgThread = GetWindowThreadProcessId(fg, out _);
        uint self = GetCurrentThreadId();
        bool attached = fgThread != 0 && fgThread != self && AttachThreadInput(self, fgThread, true);
        try
        {
            SetForegroundWindow(h);
            BringWindowToTop(h);
        }
        finally
        {
            if (attached) AttachThreadInput(self, fgThread, false);
        }
    }

    /// <summary>
    /// 문자열을 유니코드 키 입력으로 보낸다. 한글도 입력기 상태와 무관하게 들어간다. 줄바꿈은 Shift+Enter.
    /// 보내는 도중에 다른 창이 앞으로 나오면 그 창에 글자가 들어가지 않도록 멈춘다.
    /// </summary>
    public static void TypeText(IntPtr target, string text)
    {
        // 글자 하나(누름+뗌)나 Shift+Enter 하나를 한 단위로 묶어, 단위 사이에서만 끊는다.
        var units = new List<List<INPUT>>();
        foreach (var ch in text.Replace("\r\n", "\n").Replace('\r', '\n'))
        {
            var unit = new List<INPUT>();
            if (ch == '\n') AddChord(unit, [0x10], 0x0D);
            else { unit.Add(Unicode(ch, false)); unit.Add(Unicode(ch, true)); }
            units.Add(unit);
        }
        // 한꺼번에 대기열에 넣으면 중간에 전면 창이 바뀌어도 남은 글자가 모두 새 창으로 간다.
        // 4글자씩 보내고 잠깐 쉬어 대기열이 비게 한 뒤, 다음 묶음 전에 전면 창을 다시 확인한다.
        foreach (var batch in units.Chunk(4))
        {
            Send(target, batch.SelectMany(u => u).ToList());
            Thread.Sleep(25);
        }
    }

    /// <summary>"Ctrl+Shift+T", "Enter", "Alt+Left" 같은 키 조합을 보낸다.</summary>
    public static void SendChord(IntPtr target, string chord)
    {
        var parts = chord.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (parts.Length == 0) throw new ArgumentException("키 조합이 비어 있습니다.");
        var mods = new List<ushort>();
        foreach (var m in parts[..^1])
        {
            mods.Add(m.ToLowerInvariant() switch
            {
                "ctrl" or "control" => (ushort)0x11,
                "shift" => (ushort)0x10,
                "alt" => (ushort)0x12,
                "win" or "meta" => (ushort)0x5B,
                _ => throw new ArgumentException($"알 수 없는 보조 키: {m}"),
            });
        }
        var list = new List<INPUT>();
        AddChord(list, mods, KeyCode(parts[^1]));
        Send(target, list);
    }

    static ushort KeyCode(string key)
    {
        var k = key.ToLowerInvariant();
        if (k.Length == 1 && char.IsAsciiLetterOrDigit(k[0])) return char.ToUpperInvariant(k[0]);
        if (k.Length is 2 or 3 && k[0] == 'f' && int.TryParse(k[1..], out var fn) && fn is >= 1 and <= 12) return (ushort)(0x70 + fn - 1);
        return k switch
        {
            "enter" or "return" => 0x0D,
            "esc" or "escape" => 0x1B,
            "tab" => 0x09,
            "space" => 0x20,
            "backspace" => 0x08,
            "delete" or "del" => 0x2E,
            "insert" => 0x2D,
            "home" => 0x24,
            "end" => 0x23,
            "pageup" => 0x21,
            "pagedown" => 0x22,
            "left" => 0x25,
            "up" => 0x26,
            "right" => 0x27,
            "down" => 0x28,
            _ => throw new ArgumentException($"알 수 없는 키: {key}"),
        };
    }

    static bool IsExtended(ushort vk) => vk is 0x21 or 0x22 or 0x23 or 0x24 or 0x25 or 0x26 or 0x27 or 0x28 or 0x2D or 0x2E;

    static void AddChord(List<INPUT> list, IList<ushort> mods, ushort vk)
    {
        foreach (var m in mods) list.Add(Key(m, false));
        list.Add(Key(vk, false));
        list.Add(Key(vk, true));
        for (int i = mods.Count - 1; i >= 0; i--) list.Add(Key(mods[i], true));
    }

    static INPUT Key(ushort vk, bool up) => new()
    {
        type = INPUT_KEYBOARD,
        u = new InputUnion { ki = new KEYBDINPUT { wVk = vk, dwFlags = (up ? KEYEVENTF_KEYUP : 0) | (IsExtended(vk) ? KEYEVENTF_EXTENDEDKEY : 0) } },
    };

    static INPUT Unicode(char ch, bool up) => new()
    {
        type = INPUT_KEYBOARD,
        u = new InputUnion { ki = new KEYBDINPUT { wScan = ch, dwFlags = KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0) } },
    };

    static void Send(IntPtr target, List<INPUT> list)
    {
        if (list.Count == 0) return;
        // 키 입력은 그 순간의 전면 창으로 간다. 대상 창이 아니면 보내지 않는다(다른 앱에 글자가 들어가는 사고 방지).
        if (!IsForeground(target))
            throw new InvalidOperationException("PC에서 다른 창이 앞으로 나와서 키 입력을 멈췄습니다. 다시 시도해 주세요.");
        var arr = list.ToArray();
        uint sent = SendInput((uint)arr.Length, arr, Marshal.SizeOf<INPUT>());
        if (sent != arr.Length)
            throw new InvalidOperationException(ElevatedForegroundNotice() ?? "키 입력이 막혔습니다. PC가 잠겨 있거나, 관리자 권한 창이 앞에 있을 수 있습니다.");
    }
}
