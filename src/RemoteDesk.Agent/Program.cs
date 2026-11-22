using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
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

// 실행할 때마다 새 접근 토큰을 만든다. 이 토큰이 있어야 PC를 조작할 수 있다.
var token = Convert.ToBase64String(RandomNumberGenerator.GetBytes(24)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
var tokenBytes = Encoding.UTF8.GetBytes(token);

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

var api = app.MapGroup("/api").AddEndpointFilter(async (ctx, next) =>
{
    var auth = ctx.HttpContext.Request.Headers.Authorization.ToString();
    var given = auth.StartsWith("Bearer ", StringComparison.Ordinal) ? Encoding.UTF8.GetBytes(auth[7..]) : [];
    if (!CryptographicOperations.FixedTimeEquals(given, tokenBytes))
        return Results.Json(new { error = "접근 토큰이 없거나 맞지 않습니다. PC 에이전트 창에 나온 주소로 다시 여세요." }, statusCode: 401);
    return await next(ctx);
});

api.MapGet("/windows", (UiaService uia) => uia.ListWindows());

api.MapGet("/windows/{hwnd:long}/tree", (long hwnd, string? since, UiaService uia) =>
{
    Snapshot? snap;
    try
    {
        snap = uia.Read(hwnd);
    }
    catch (System.Runtime.InteropServices.COMException ex)
    {
        // 막 열린 창이나 응답하지 않는 앱은 UIA가 요소를 내주지 못할 수 있다. 잠시 뒤 다시 읽으면 된다.
        return Results.Json(new { error = $"창이 아직 응답하지 않습니다. 잠시 뒤 다시 읽습니다. (0x{ex.HResult:X8})" }, statusCode: 503);
    }
    if (snap is null) return Results.Json(new { error = "창이 닫혔습니다." }, statusCode: 404);
    if (since == snap.Hash) return Results.NoContent();
    return Results.Text(snap.Json, "application/json; charset=utf-8");
});

api.MapPost("/windows/{hwnd:long}/act", (long hwnd, ActRequest req, UiaService uia) =>
{
    var res = uia.Act(hwnd, req);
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

Console.OutputEncoding = Encoding.UTF8;
Console.WriteLine();
Console.WriteLine("  remote-desk 에이전트가 실행 중입니다. 이 창을 닫으면 종료됩니다.");
Console.WriteLine();
if (lan)
{
    var ips = LanAddresses();
    if (ips.Count == 0) Console.WriteLine("  ⚠ 연결된 네트워크를 찾지 못했습니다.");
    foreach (var ip in ips) Console.WriteLine($"  휴대폰에서 열기: http://{ip}:{port}/?t={token}");
    if (ips.Count > 0)
    {
        Console.WriteLine();
        Console.WriteLine("  휴대폰 카메라로 아래 QR을 찍으세요 (같은 Wi-Fi에 있어야 합니다).");
        var qr = new QRCodeGenerator().CreateQrCode($"http://{ips[0]}:{port}/?t={token}", QRCodeGenerator.ECCLevel.L);
        Console.WriteLine(new AsciiQRCode(qr).GetGraphicSmall());
    }
    Console.WriteLine("  ⚠ 시제품이라 통신이 암호화되지 않습니다. 믿을 수 있는 집 Wi-Fi에서만 쓰세요.");
    Console.WriteLine("  ⚠ 처음 실행하면 Windows 방화벽이 '개인 네트워크' 허용을 물어봅니다. 허용해야 휴대폰이 접속됩니다.");
}
else
{
    Console.WriteLine($"  이 PC에서 열기: http://127.0.0.1:{port}/?t={token}");
    Console.WriteLine("  휴대폰에서 쓰려면 --lan 옵션으로 실행하세요.");
}
Console.WriteLine();
await app.WaitForShutdownAsync();
return 0;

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
