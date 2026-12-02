using System.Net;
using RemoteDesk.Agent;
using Xunit;

public class AuditLogTests
{
    static readonly DateTimeOffset Fixed = new(2026, 12, 3, 7, 30, 0, TimeSpan.FromHours(9));

    [Fact]
    public void 입력한_글자는_남기지_않고_글자_수만_적는다()
    {
        var line = AuditLog.Describe(new ActRequest("type", "1.2", "비밀번호123", Replace: true, Submit: true));

        Assert.Equal("type(7자, 바꾸기, 제출)", line);
        Assert.DoesNotContain("비밀번호", line);
    }

    [Fact]
    public void 값_입력도_글자_수만_적는다()
    {
        Assert.Equal("setValue(5자)", AuditLog.Describe(new ActRequest("setValue", "1", "hello")));
    }

    [Fact]
    public void 키_조합과_스크롤_방향은_그대로_적는다()
    {
        Assert.Equal("key(Ctrl+C)", AuditLog.Describe(new ActRequest("key", null, "Ctrl+C")));
        Assert.Equal("scroll(down)", AuditLog.Describe(new ActRequest("scroll", "1", "down")));
        Assert.Equal("invoke", AuditLog.Describe(new ActRequest("invoke", "1", null)));
    }

    [Fact]
    public void 날짜별_파일과_콘솔에_같은_줄을_남긴다()
    {
        var dir = Path.Combine(Path.GetTempPath(), "rd-audit-" + Guid.NewGuid().ToString("N"));
        var console = new StringWriter();
        try
        {
            var log = new AuditLog(dir, console, () => Fixed);
            log.Action(IPAddress.Parse("::ffff:192.168.0.5"), "\"메모장\" [notepad]", new ActRequest("type", "1", "abc"), "Edit \"본문\"", "성공");
            log.Pairing(IPAddress.Loopback, ok: false);

            Assert.Equal(Path.Combine(dir, "audit-20261203.log"), log.CurrentFile);
            var lines = File.ReadAllLines(log.CurrentFile!);
            Assert.Equal(2, lines.Length);
            Assert.Equal("2026-12-03 07:30:00 +09:00 192.168.0.5 type(3자) · 창 \"메모장\" [notepad] · 대상 Edit \"본문\" · 성공", lines[0]);
            Assert.Contains("127.0.0.1 기기 연결 거부", lines[1]);
            Assert.Contains(lines[0], console.ToString());
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void 파일에_못_쓰면_콘솔에_한_번_알리고_콘솔_기록은_계속한다()
    {
        // 폴더 자리에 파일이 있으면 폴더를 만들 수 없다.
        var blocker = Path.GetTempFileName();
        var console = new StringWriter();
        try
        {
            var log = new AuditLog(blocker, console, () => Fixed);
            log.Pairing(null, ok: true);
            log.Pairing(null, ok: true);

            var text = console.ToString();
            Assert.Equal(1, text.Split("동작 기록 파일에 쓰지 못해").Length - 1);
            Assert.Equal(2, text.Split("기기 연결됨").Length - 1);
        }
        finally
        {
            File.Delete(blocker);
        }
    }
}
