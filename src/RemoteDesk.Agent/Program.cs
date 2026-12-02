using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using QRCoder;
using RemoteDesk.Agent;

// 사용법: RemoteDesk.Agent [--lan] [--port 8790]
//   기본은 이 PC(127.0.0.1)에서만 접속을 받는다. 휴대폰에서 쓰려면 --lan.
var lan = args.Contains("--lan");
var port = 8790;
var portIdx = Array.IndexOf(args, "--port");
if (portIdx >= 0 && (portIdx + 1 >= args.Length || !int.TryParse(args[portIdx + 1], out port) || port is < 1 or > 65535))
{
    Console.Error.WriteLine("--port 뒤에는 1~65535 사이의 숫자가 와야 합니다.");
    return 2;
}

// 실행할 때마다 새 접근 토큰을 만든다. 주소·QR에는 토큰 대신 한 번만 쓸 수 있는 연결 코드를 넣는다.
var gate = new AccessGate();
Console.OutputEncoding = Encoding.UTF8;
var audit = new AuditLog(AuditLog.DefaultDirectory, Console.Out);

var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args,
    ContentRootPath = AppContext.BaseDirectory,
    WebRootPath = Path.Combine(AppContext.BaseDirectory, "wwwroot"),
});
builder.WebHost.UseUrls(lan ? $"http://0.0.0.0:{port}" : $"http://127.0.0.1:{port}");
builder.Logging.SetMinimumLevel(LogLevel.Warning);
builder.Services.AddSingleton<UiaService>();
builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.PropertyNameCaseInsensitive = true);

var app = builder.Build();
app.Use(async (ctx, next) =>
{
    ctx.Response.Headers["Cache-Control"] = "no-store";
    ctx.Response.Headers["X-Content-Type-Options"] = "nosniff";
    ctx.Response.Headers["Referrer-Policy"] = "no-referrer";
    await next();
});
app.UseDefaultFiles();
app.UseStaticFiles();

// 연결 코드 → 접근 토큰 교환. 코드는 한 번 쓰면 바뀌므로, 다른 기기를 연결하려면 콘솔에 새로 나온 주소를 쓴다.
app.MapPost("/pair", (PairRequest req, HttpContext http) =>
{
    var token = gate.Redeem(req.Code);
    audit.Pairing(http.Connection.RemoteIpAddress, token is not null);
    if (token is null)
        return Results.Json(new { error = "연결 코드가 이미 쓰였거나 맞지 않습니다. PC 에이전트 창에 새로 나온 주소(QR)로 다시 여세요." }, statusCode: 401);
    PrintAddresses("다른 기기를 연결하려면 아래 새 주소를 쓰세요(연결 코드는 한 번만 쓸 수 있습니다).");
    return Results.Json(new { token });
});

var api = app.MapGroup("/api").AddEndpointFilter(async (ctx, next) =>
{
    if (!gate.IsAuthorized(ctx.HttpContext.Request.Headers.Authorization.ToString()))
        return Results.Json(new { error = "접근 토큰이 없거나 맞지 않습니다. PC 에이전트 창에 나온 주소로 다시 여세요." }, statusCode: 401);
    return await next(ctx);
});

api.MapGet("/windows", (UiaService uia) => uia.ListWindows());

api.MapGet("/windows/{hwnd:long}/tree", (long hwnd, string? since, UiaService uia) =>
{
    Snapshot? snap = null;
    // 막 열린 창이나 잠깐 바쁜 앱은 UIA가 요소를 내주지 못할 수 있다(COM 예외). 짧게 쉬었다가 두 번 더 읽고,
    // 그래도 안 되면 503으로 알린다(휴대폰은 다음 주기에 다시 읽는다).
    int[] backoffMs = [150, 400];
    for (int attempt = 0; ; attempt++)
    {
        try
        {
            snap = uia.Read(hwnd);
            break;
        }
        catch (COMException) when (attempt < backoffMs.Length)
        {
            Thread.Sleep(backoffMs[attempt]);
        }
        catch (COMException ex)
        {
            return Results.Json(new { error = $"창이 아직 응답하지 않습니다. 잠시 뒤 다시 읽습니다. (0x{ex.HResult:X8})" }, statusCode: 503);
        }
    }
    if (snap is null) return Results.Json(new { error = "창이 닫혔습니다." }, statusCode: 404);
    if (since == snap.Hash) return Results.NoContent();
    return Results.Text(snap.Json, "application/json; charset=utf-8");
});

// 휴대폰이 창에서 나갈 때: 에이전트가 복원했던 최소화 창을 다시 최소화한다.
api.MapPost("/windows/{hwnd:long}/release", (long hwnd, UiaService uia) => Results.Json(new { minimized = uia.Release(hwnd) }));

api.MapPost("/windows/{hwnd:long}/act", (long hwnd, ActRequest req, UiaService uia, HttpContext http) =>
{
    // 동작 전에 대상을 적어 둔다(동작 뒤에는 요소가 사라질 수 있다).
    var window = UiaService.DescribeWindow(hwnd);
    var target = uia.DescribeTarget(hwnd, req.Id);
    var from = http.Connection.RemoteIpAddress;
    ActResult res;
    try
    {
        res = uia.Act(hwnd, req);
    }
    catch (Exception ex)
    {
        audit.Action(from, window, req, target, $"내부 오류 {ex.GetType().Name}");
        throw;
    }
    audit.Action(from, window, req, target, res.Ok ? (res.Pending ? "요청함(처리 중)" : "성공") : $"실패: {res.Error}");
    return res.Ok ? Results.Json(res) : Results.Json(res, statusCode: 409);
});

try
{
    await app.StartAsync();
}
catch (IOException ex)
{
    Console.Error.WriteLine($"포트 {port}를 열 수 없습니다. 이미 실행 중이거나 다른 프로그램이 쓰고 있습니다. ({ex.Message})");
    return 1;
}

Console.WriteLine();
Console.WriteLine("  remote-desk 에이전트가 실행 중입니다. 이 창을 닫으면 종료됩니다.");
Console.WriteLine();
PrintAddresses(null);
if (lan)
{
    Console.WriteLine("  ⚠ 시제품이라 통신이 암호화되지 않습니다. 믿을 수 있는 집 Wi-Fi에서만 쓰세요.");
    Console.WriteLine("  ⚠ 처음 실행하면 Windows 방화벽이 '개인 네트워크' 허용을 물어봅니다. 허용해야 휴대폰이 접속됩니다.");
}
else
{
    Console.WriteLine("  휴대폰에서 쓰려면 --lan 옵션으로 실행하세요.");
}
Console.WriteLine($"  휴대폰에서 보낸 동작은 이 창과 {audit.CurrentFile}에 기록됩니다(입력한 글자는 글자 수만).");
Console.WriteLine();
await app.WaitForShutdownAsync();
return 0;

// 접속 주소(연결 코드 포함)를 콘솔에 보여 준다. 연결 코드가 바뀔 때마다 다시 부른다.
void PrintAddresses(string? heading)
{
    var code = gate.PairCode;
    lock (Console.Out)
    {
        if (heading is not null) Console.WriteLine($"  {heading}");
        if (!lan)
        {
            Console.WriteLine($"  이 PC에서 열기: http://127.0.0.1:{port}/?c={code}");
            Console.WriteLine();
            return;
        }
        var ips = LanAddresses();
        if (ips.Count == 0) Console.WriteLine("  ⚠ 연결된 네트워크를 찾지 못했습니다.");
        foreach (var ip in ips) Console.WriteLine($"  휴대폰에서 열기: http://{ip}:{port}/?c={code}");
        if (ips.Count > 0)
        {
            Console.WriteLine();
            Console.WriteLine("  휴대폰 카메라로 아래 QR을 찍으세요 (같은 Wi-Fi에 있어야 합니다).");
            var qr = new QRCodeGenerator().CreateQrCode($"http://{ips[0]}:{port}/?c={code}", QRCodeGenerator.ECCLevel.L);
            Console.WriteLine(new AsciiQRCode(qr).GetGraphicSmall());
        }
    }
}

static List<string> LanAddresses() =>
    NetworkInterface.GetAllNetworkInterfaces()
        .Where(n => n.OperationalStatus == OperationalStatus.Up
                    && n.NetworkInterfaceType is not NetworkInterfaceType.Loopback and not NetworkInterfaceType.Tunnel
                    && n.GetIPProperties().GatewayAddresses.Any(g => g.Address.AddressFamily == AddressFamily.InterNetwork && !g.Address.Equals(IPAddress.Any)))
        .SelectMany(n => n.GetIPProperties().UnicastAddresses)
        .Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(a.Address))
        .Select(a => a.Address.ToString())
        .Distinct()
        .ToList();

record PairRequest(string? Code);
