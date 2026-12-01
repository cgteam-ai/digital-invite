using InvitationPlatform.Domain.Entities;
using InvitationPlatform.Infrastructure.Data;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace InvitationPlatform.Api.Services;

/// <summary>
/// Optimistic concurrency for invitation content, shared by the admin and couple editors. Both
/// rewrite every section on save, so without this the second of two overlapping saves silently
/// erased the first person's edits. See <see cref="Invitation.ContentVersion"/>.
/// </summary>
public static class ContentVersioning
{
    public const string ConflictMessage =
        "Someone else saved changes to this invitation while you were editing. " +
        "Reload to see their changes, then make yours again.";

    /// <summary>A 409 when the editor's copy is out of date; null when the save may go ahead.</summary>
    public static IActionResult? CheckStale(ControllerBase c, Invitation inv, int? expectedVersion) =>
        expectedVersion.HasValue && expectedVersion.Value != inv.ContentVersion
            ? Stale(c, inv.ContentVersion)
            : null;

    /// <summary>
    /// Bumps the version and saves. The version is also an EF concurrency token, so a save that
    /// raced past <see cref="CheckStale"/> still loses at the database instead of overwriting.
    /// </summary>
    public static async Task<IActionResult> SaveAsync(ControllerBase c, AppDbContext db, Invitation inv)
    {
        inv.ContentVersion++;
        try
        {
            await db.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            var current = await db.Invitations.AsNoTracking()
                .Where(i => i.Id == inv.Id).Select(i => i.ContentVersion).FirstOrDefaultAsync();
            return Stale(c, current);
        }
        return c.Ok(new { contentVersion = inv.ContentVersion });
    }

    private static ConflictObjectResult Stale(ControllerBase c, int current) =>
        c.Conflict(new { error = ConflictMessage, contentVersion = current });
}
