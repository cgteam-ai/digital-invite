using System.Collections.Concurrent;

namespace InvitationPlatform.Api.Auth;

/// <summary>
/// Slows down password guessing without locking out real people.
///
/// It counts only FAILED sign-ins. A correct password never adds to any count, so a hundred
/// couples and planners behind one mobile carrier's shared address (common here), an office or a
/// venue Wi-Fi are never refused because of each other. Three counts, each over
/// <see cref="Window"/>:
///
///  • account + address  — <see cref="MaxPerAccountAndIp"/>. Someone mistyping their own password,
///    or a script guessing one account from one place. Pauses only that pair: the real owner on
///    another network still signs in, so a stranger cannot lock them out this way.
///  • account, anywhere  — <see cref="MaxPerAccount"/>. Guessing one account from many addresses,
///    which a per-address limit never sees.
///  • address, any account — <see cref="MaxPerIp"/>. One address trying many accounts.
///
/// A successful sign-in clears that account's counts. In memory, per API instance: enough for the
/// single-container deployment, and a restart merely resets the counts.
/// </summary>
public sealed class LoginGuard(TimeProvider clock)
{
    public const int MaxPerAccountAndIp = 5;
    public const int MaxPerAccount = 50;
    public const int MaxPerIp = 30;
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(15);

    private readonly ConcurrentDictionary<string, (int Count, DateTimeOffset Since)> _fails = new();
    private DateTimeOffset _lastSweep = DateTimeOffset.MinValue;

    public LoginGuard() : this(TimeProvider.System) { }

    /// <summary>
    /// When this attempt must be refused without checking the password: how long until it may
    /// try again. Null when it may go ahead.
    /// </summary>
    public TimeSpan? RetryAfter(string account, string? ip)
    {
        var now = clock.GetUtcNow();
        TimeSpan? wait = null;
        foreach (var (key, max) in Keys(account, ip))
            if (_fails.TryGetValue(key, out var e) && now - e.Since < Window && e.Count >= max)
            {
                var left = Window - (now - e.Since);
                if (wait is null || left > wait) wait = left;
            }
        return wait;
    }

    /// <summary>Records a wrong password (or an unknown account).</summary>
    public void RecordFailure(string account, string? ip)
    {
        var now = clock.GetUtcNow();
        foreach (var (key, _) in Keys(account, ip))
            _fails.AddOrUpdate(key, _ => (1, now),
                (_, e) => now - e.Since >= Window ? (1, now) : (e.Count + 1, e.Since));
        Sweep(now);
    }

    /// <summary>The right password: the owner is back, so their account's counts start over.</summary>
    public void RecordSuccess(string account, string? ip)
    {
        _fails.TryRemove(PairKey(account, ip), out _);
        _fails.TryRemove(AccountKey(account), out _);
    }

    private static IEnumerable<(string Key, int Max)> Keys(string account, string? ip)
    {
        yield return (PairKey(account, ip), MaxPerAccountAndIp);
        yield return (AccountKey(account), MaxPerAccount);
        yield return ("ip|" + Ip(ip), MaxPerIp);
    }

    private static string PairKey(string account, string? ip) => "pair|" + account + "|" + Ip(ip);
    private static string AccountKey(string account) => "acct|" + account;
    private static string Ip(string? ip) => string.IsNullOrEmpty(ip) ? "unknown" : ip;

    // Expired entries are dropped now and then, so the table cannot grow without bound.
    private void Sweep(DateTimeOffset now)
    {
        if (now - _lastSweep < Window) return;
        _lastSweep = now;
        foreach (var (k, e) in _fails)
            if (now - e.Since >= Window) _fails.TryRemove(k, out _);
    }
}
