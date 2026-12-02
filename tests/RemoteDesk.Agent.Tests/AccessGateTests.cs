using RemoteDesk.Agent;
using Xunit;

public class AccessGateTests
{
    [Fact]
    public void 연결_코드는_한_번만_토큰으로_바꿀_수_있다()
    {
        var gate = new AccessGate();
        var code = gate.PairCode;

        Assert.Equal(gate.Token, gate.Redeem(code));
        Assert.Null(gate.Redeem(code));
        Assert.NotEqual(code, gate.PairCode);
    }

    [Fact]
    public void 새로_나온_연결_코드로_다른_기기를_연결할_수_있다()
    {
        var gate = new AccessGate();
        gate.Redeem(gate.PairCode);

        Assert.Equal(gate.Token, gate.Redeem(gate.PairCode));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("틀린코드")]
    public void 틀린_연결_코드는_거부하고_지금_코드를_바꾸지_않는다(string? wrong)
    {
        var gate = new AccessGate();
        var code = gate.PairCode;

        Assert.Null(gate.Redeem(wrong));
        Assert.Equal(code, gate.PairCode);
    }

    [Fact]
    public void 토큰과_연결_코드는_다르고_실행마다_새로_만든다()
    {
        var a = new AccessGate();
        var b = new AccessGate();

        Assert.NotEqual(a.Token, a.PairCode);
        Assert.NotEqual(a.Token, b.Token);
    }

    [Fact]
    public void Bearer_토큰이_맞을_때만_허가한다()
    {
        var gate = new AccessGate();

        Assert.True(gate.IsAuthorized($"Bearer {gate.Token}"));
        Assert.False(gate.IsAuthorized(null));
        Assert.False(gate.IsAuthorized(""));
        Assert.False(gate.IsAuthorized(gate.Token));
        Assert.False(gate.IsAuthorized($"Bearer {gate.PairCode}"));
        Assert.False(gate.IsAuthorized($"bearer {gate.Token}"));
    }
}
