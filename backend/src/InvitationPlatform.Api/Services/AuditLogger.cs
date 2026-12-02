using System.Security.Claims;
using System.Text.Json;
using InvitationPlatform.Domain.Entities;
using InvitationPlatform.Infrastructure.Data;

namespace InvitationPlatform.Api.Services;

/// <summary>
/// Records what the team does: the "log of the changes our team makes to invitations and
/// accounts, with the time and the IP address" that the privacy policy describes (kept 12 months,
/// see <see cref="RetentionService"/>). Entries are added to the same DbContext, so they are
/// saved in the same transaction as the change they describe — a change that fails is not logged,
/// and a logged change cannot be lost.
///
/// Details are a small, explicit set of fields per action. Never passwords, never hashes.
/// </summary>
public class AuditLogger(AppDbContext db, IHttpContextAccessor http)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>Queues an entry; it is written by the caller's next SaveChanges.</summary>
    public void Add(string action, string entityType, Guid? entityId, Guid? invitationId = null, object? details = null,
        Guid? adminId = null)
    {
        var ctx = http.HttpContext;
        var actor = adminId ?? (Guid.TryParse(ctx?.User.FindFirstValue(ClaimTypes.NameIdentifier), out var id)
                                && (ctx!.User.IsInRole("SuperAdmin") || ctx.User.IsInRole("Admin")) ? id : null);
        db.AuditLog.Add(new AuditLog
        {
            AdminId = actor,
            InvitationId = invitationId,
            Action = action.Length > 64 ? action[..64] : action,
            EntityType = entityType,
            EntityId = entityId,
            Details = details is null ? null : JsonSerializer.Serialize(details, Json),
            IpAddress = ctx?.Connection.RemoteIpAddress?.ToString(),
            CreatedAt = DateTime.UtcNow
        });
    }
}
