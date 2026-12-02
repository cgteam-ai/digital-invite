using InvitationPlatform.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace InvitationPlatform.Api.Services;

/// <summary>How long personal data is kept. Bound from the "Retention" configuration section.</summary>
public class RetentionOptions
{
    /// <summary>IP address and browser type recorded with an RSVP or a demo request.</summary>
    public int IpAddressDays { get; set; } = 90;

    /// <summary>Demo requests themselves (the privacy policy promises at most 12 months).</summary>
    public int DemoRequestMonths { get; set; } = 12;

    /// <summary>The audit log of team changes (the privacy policy promises at most 12 months).</summary>
    public int AuditLogMonths { get; set; } = 12;
}

public record RetentionResult(int RsvpsCleared, int DemoIpsCleared, int DemoRequestsDeleted, int AuditEntriesDeleted);

/// <summary>
/// Applies the retention periods in the privacy policy. Runs a minute after start-up and then
/// once a day. Ordinary queries rather than bulk SQL, so the same code runs under the unit-test
/// provider; the volumes involved are small.
/// </summary>
public class RetentionService(IServiceScopeFactory scopes, IOptions<RetentionOptions> options, ILogger<RetentionService> log)
    : BackgroundService
{
    public static async Task<RetentionResult> PurgeAsync(AppDbContext db, RetentionOptions o, DateTime utcNow, CancellationToken ct = default)
    {
        var ipCutoff = utcNow.AddDays(-o.IpAddressDays);

        var rsvps = await db.Rsvps
            .Where(r => r.CreatedAt < ipCutoff && (r.IpAddress != null || r.UserAgent != null))
            .ToListAsync(ct);
        foreach (var r in rsvps) { r.IpAddress = null; r.UserAgent = null; }

        var demoIps = await db.DemoRequests
            .Where(d => d.CreatedAt < ipCutoff && d.IpAddress != null)
            .ToListAsync(ct);
        foreach (var d in demoIps) d.IpAddress = null;

        var oldDemos = await db.DemoRequests
            .Where(d => d.CreatedAt < utcNow.AddMonths(-o.DemoRequestMonths))
            .ToListAsync(ct);
        db.DemoRequests.RemoveRange(oldDemos);

        var oldAudit = await db.AuditLog
            .Where(a => a.CreatedAt < utcNow.AddMonths(-o.AuditLogMonths))
            .ToListAsync(ct);
        db.AuditLog.RemoveRange(oldAudit);

        await db.SaveChangesAsync(ct);
        return new RetentionResult(rsvps.Count, demoIps.Count, oldDemos.Count, oldAudit.Count);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try { await Task.Delay(TimeSpan.FromMinutes(1), stoppingToken); }
        catch (OperationCanceledException) { return; }

        using var timer = new PeriodicTimer(TimeSpan.FromDays(1));
        do
        {
            try
            {
                using var scope = scopes.CreateScope();
                var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
                var r = await PurgeAsync(db, options.Value, DateTime.UtcNow, stoppingToken);
                if (r != new RetentionResult(0, 0, 0, 0))
                    log.LogInformation("Retention: cleared IP/browser on {Rsvps} RSVPs and {Demos} demo requests; deleted {OldDemos} demo requests and {Audit} audit entries",
                        r.RsvpsCleared, r.DemoIpsCleared, r.DemoRequestsDeleted, r.AuditEntriesDeleted);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // A failed run is retried tomorrow; it must never take the API down.
                log.LogError(ex, "Retention run failed");
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false));
    }
}
