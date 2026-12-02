using System.Globalization;
using System.Net;

namespace RemoteDesk.Agent;

/// <summary>
/// 휴대폰에서 PC로 보낸 동작과 기기 연결을 PC 쪽에 남긴다(에이전트 콘솔 + 날짜별 파일).
/// 입력한 글자 자체는 비밀번호일 수 있어 남기지 않고 글자 수만 적는다.
/// </summary>
public sealed class AuditLog
{
    readonly string? _dir;
    readonly Func<DateTimeOffset> _now;
    readonly TextWriter _console;
    // 콘솔에 주소·QR을 찍는 쪽(Program)도 Console.Out으로 잠그므로, 같은 객체로 잠가 줄이 섞이지 않게 한다.
    readonly object _lock;
    bool _fileFailed;

    /// <param name="dir">기록 파일 폴더. null이면 콘솔에만 남긴다.</param>
    public AuditLog(string? dir, TextWriter console, Func<DateTimeOffset>? now = null)
    {
        _dir = dir;
        _console = console;
        _lock = console;
        _now = now ?? (() => DateTimeOffset.Now);
    }

    /// <summary>기본 위치: %LOCALAPPDATA%\remote-desk\logs</summary>
    public static string DefaultDirectory =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "remote-desk", "logs");

    /// <summary>지금 쓰는 기록 파일 경로(콘솔 전용이면 null).</summary>
    public string? CurrentFile => _dir is null ? null : Path.Combine(_dir, $"audit-{_now():yyyyMMdd}.log");

    public void Pairing(IPAddress? from, bool ok) =>
        Write(from, ok ? "기기 연결됨" : "기기 연결 거부(연결 코드가 맞지 않음)");

    public void Action(IPAddress? from, string window, ActRequest req, string target, string outcome) =>
        Write(from, $"{Describe(req)} · 창 {window} · 대상 {target} · {outcome}");

    /// <summary>동작을 사람이 읽을 수 있게 적는다. 글자 입력은 내용 대신 글자 수만.</summary>
    public static string Describe(ActRequest req)
    {
        var what = req.Action switch
        {
            "type" or "setValue" => $"{req.Action}({(req.Value ?? "").Length}자{(req.Replace ? ", 바꾸기" : "")}{(req.Submit ? ", 제출" : "")})",
            "key" or "scroll" => $"{req.Action}({Clip(req.Value, 40)})",
            _ => req.Action,
        };
        return what;
    }

    void Write(IPAddress? from, string message)
    {
        var line = $"{_now().ToString("yyyy-MM-dd HH:mm:ss zzz", CultureInfo.InvariantCulture)} {(from is null ? "-" : Normalize(from))} {message}";
        lock (_lock)
        {
            _console.WriteLine("  [기록] " + line);
            if (_dir is null || _fileFailed) return;
            try
            {
                Directory.CreateDirectory(_dir);
                File.AppendAllText(CurrentFile!, line + Environment.NewLine);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // 파일에 못 쓰면 콘솔 기록만 남는다는 사실을 한 번 알리고, 동작 자체는 막지 않는다.
                _fileFailed = true;
                _console.WriteLine($"  ⚠ 동작 기록 파일에 쓰지 못해 이후 기록은 이 창에만 남깁니다: {ex.Message}");
            }
        }
    }

    static string Normalize(IPAddress ip) => (ip.IsIPv4MappedToIPv6 ? ip.MapToIPv4() : ip).ToString();

    internal static string Clip(string? s, int max)
    {
        s = (s ?? "").ReplaceLineEndings(" ");
        return s.Length <= max ? s : s[..max] + "…";
    }
}
