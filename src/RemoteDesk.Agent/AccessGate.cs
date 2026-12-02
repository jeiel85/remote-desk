using System.Security.Cryptography;
using System.Text;

namespace RemoteDesk.Agent;

/// <summary>
/// 접속 허가. 실행할 때마다 새 접근 토큰을 만들고, QR·주소에는 토큰 대신 한 번만 쓸 수 있는 연결 코드를 넣는다.
/// 휴대폰이 연결 코드를 내면 접근 토큰을 돌려주고 코드는 바로 새것으로 바꾼다. 그래서 주소 표시줄·방문 기록에
/// 남은 주소로는 다시 접속할 수 없다.
/// </summary>
public sealed class AccessGate
{
    readonly byte[] _tokenBytes;
    readonly object _lock = new();
    string _pairCode;

    public AccessGate()
    {
        Token = NewSecret(24);
        _tokenBytes = Encoding.UTF8.GetBytes(Token);
        _pairCode = NewSecret(16);
    }

    /// <summary>API 호출에 쓰는 접근 토큰. 에이전트가 끝나면 무효가 된다.</summary>
    public string Token { get; }

    /// <summary>지금 쓸 수 있는 연결 코드(한 번 쓰면 바뀐다).</summary>
    public string PairCode { get { lock (_lock) return _pairCode; } }

    /// <summary>Authorization 헤더가 "Bearer 접근토큰"인지 일정 시간 비교로 확인한다.</summary>
    public bool IsAuthorized(string? authorization)
    {
        var auth = authorization ?? "";
        var given = auth.StartsWith("Bearer ", StringComparison.Ordinal) ? Encoding.UTF8.GetBytes(auth[7..]) : [];
        return CryptographicOperations.FixedTimeEquals(given, _tokenBytes);
    }

    /// <summary>
    /// 연결 코드가 맞으면 접근 토큰을 돌려주고 코드를 새것으로 바꾼다. 틀리거나 이미 쓴 코드면 null.
    /// </summary>
    public string? Redeem(string? code)
    {
        if (string.IsNullOrEmpty(code)) return null;
        lock (_lock)
        {
            if (!CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(code), Encoding.UTF8.GetBytes(_pairCode)))
                return null;
            _pairCode = NewSecret(16);
            return Token;
        }
    }

    static string NewSecret(int bytes) =>
        Convert.ToBase64String(RandomNumberGenerator.GetBytes(bytes)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
