using System.Collections.Concurrent;

namespace InvitationPlatform.Api.Auth;

/// <summary>
/// Slows down guessing of personal guest links, which are name-based (/invite/maya-haddad).
///
/// It counts only MISSES — lookups for a link that does not exist — per client IP. A guest
/// opening their real invitation never adds to it, so a hundred guests behind one venue Wi-Fi or
/// one mobile carrier's shared address are never refused. Someone trying names produces mostly
/// misses, and is stopped after <see cref="MaxMisses"/> in <see cref="Window"/>.
///
/// In memory, per API instance: enough for the single-container deployment, and a restart
/// merely resets the counts.
/// </summary>
public sealed class GuestLinkGuard(TimeProvider clock)
{
    public const int MaxMisses = 30;
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(10);

    private readonly ConcurrentDictionary<string, (int Count, DateTimeOffset Since)> _misses = new();
    private DateTimeOffset _lastSweep = DateTimeOffset.MinValue;

    public GuestLinkGuard() : this(TimeProvider.System) { }

    /// <summary>True when this caller has missed too often recently and should get a 429.</summary>
    public bool IsBlocked(string? ip)
    {
        var now = clock.GetUtcNow();
        return _misses.TryGetValue(Key(ip), out var e) && now - e.Since < Window && e.Count >= MaxMisses;
    }

    /// <summary>Records a lookup for a link that does not exist.</summary>
    public void RecordMiss(string? ip)
    {
        var now = clock.GetUtcNow();
        _misses.AddOrUpdate(Key(ip), _ => (1, now),
            (_, e) => now - e.Since >= Window ? (1, now) : (e.Count + 1, e.Since));
        Sweep(now);
    }

    // Expired entries are dropped now and then, so the table cannot grow without bound.
    private void Sweep(DateTimeOffset now)
    {
        if (now - _lastSweep < Window) return;
        _lastSweep = now;
        foreach (var (k, e) in _misses)
            if (now - e.Since >= Window) _misses.TryRemove(k, out _);
    }

    private static string Key(string? ip) => string.IsNullOrEmpty(ip) ? "unknown" : ip;
}
