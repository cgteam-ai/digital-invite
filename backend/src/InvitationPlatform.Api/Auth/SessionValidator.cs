using System.Security.Claims;
using InvitationPlatform.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;

namespace InvitationPlatform.Api.Auth;

/// <summary>
/// Re-checks a signed, unexpired token against the database on every request. A JWT on its own
/// stays valid until it expires, whatever happens to the account; this is what makes
/// deactivating an account, or changing/resetting its password, take effect immediately.
/// </summary>
public static class SessionValidator
{
    /// <summary>Null when the session is still good, otherwise the reason it is not.</summary>
    public static async Task<string?> ValidateAsync(ClaimsPrincipal user, AppDbContext db, CancellationToken ct = default)
    {
        if (!Guid.TryParse(user.FindFirstValue(ClaimTypes.NameIdentifier), out var id))
            return "Token has no subject.";
        var stamp = user.FindFirstValue(JwtTokenService.StampClaim);
        if (string.IsNullOrEmpty(stamp))
            return "Token predates session stamps; sign in again.";

        var role = user.FindFirstValue(ClaimTypes.Role);
        if (role is "Admin" or "SuperAdmin")
        {
            var admin = await db.AdminAccounts.AsNoTracking()
                .Where(a => a.Id == id)
                .Select(a => new { a.IsActive, a.IsSuperAdmin, a.PasswordHash })
                .FirstOrDefaultAsync(ct);
            if (admin is null || !admin.IsActive) return "Account is no longer active.";
            // A demoted Super Admin must not keep the elevated role until the token expires.
            if (role == "SuperAdmin" && !admin.IsSuperAdmin) return "Role has changed.";
            return JwtTokenService.SecurityStamp(admin.PasswordHash) == stamp ? null : "Password has changed.";
        }

        if (role == "Client")
        {
            var client = await db.ClientAccounts.AsNoTracking()
                .Where(c => c.Id == id)
                .Select(c => new { c.IsActive, c.PasswordHash, c.InvitationId })
                .FirstOrDefaultAsync(ct);
            if (client is null || !client.IsActive) return "Account is no longer active.";
            if (user.FindFirstValue("invitation_id") != client.InvitationId.ToString()) return "Invitation has changed.";
            return JwtTokenService.SecurityStamp(client.PasswordHash) == stamp ? null : "Password has changed.";
        }

        return "Unknown role.";
    }
}
