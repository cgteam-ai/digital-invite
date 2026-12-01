using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using InvitationPlatform.Api.Dtos;
using InvitationPlatform.Api.Services;
using InvitationPlatform.Api.Services.Email;
using InvitationPlatform.Api.Services.Media;
using InvitationPlatform.Domain.Entities;
using InvitationPlatform.Domain.Enums;
using InvitationPlatform.Infrastructure.Data;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace InvitationPlatform.Api.Controllers;

[ApiController]
[Route("api/admin")]
// Only the Super Admin may reach the /admin section. Enforced server-side on every request:
// the [Authorize] filter runs before any action, so a missing/expired token yields 401 and any
// authenticated non-SuperAdmin (regular admin, client, guest) yields 403 Forbidden.
[Authorize(Roles = "SuperAdmin")]
public class AdminController(AppDbContext db) : ControllerBase
{
    private Guid CurrentAdminId =>
        Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)!.Value);

    /// <summary>The team-change log (see AuditLogger). Resolved per request; absent in unit tests that do not supply it.</summary>
    private AuditLogger? Audit => HttpContext?.RequestServices?.GetService<AuditLogger>();

    /// <summary>For creations, whose new id only exists once the row is saved.</summary>
    private async Task LogAfterAsync(string action, string entityType, Guid? entityId, Guid? invitationId, object? details)
    {
        if (Audit is not { } audit) return;
        audit.Add(action, entityType, entityId, invitationId, details);
        await db.SaveChangesAsync();
    }

    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    // ── TEMPLATES ────────────────────────────────────────────
    [HttpGet("templates")]
    public async Task<IActionResult> ListTemplates()
    {
        var rows = await db.Templates
            .Where(t => t.IsActive)
            .OrderByDescending(t => t.IsBuiltin).ThenBy(t => t.Name)
            .ToListAsync();
        return Ok(rows.Select(t => new TemplateDto(
            t.Id, t.Name, t.Description, t.IsBuiltin, t.IsActive,
            JsonSerializer.Deserialize<InvitationData>(t.Data, Json) ?? new(),
            t.EventType)));
    }

    [HttpPost("templates")]
    public async Task<IActionResult> CreateTemplate([FromBody] CreateTemplateRequest req)
    {
        var t = new Template
        {
            CreatedBy = CurrentAdminId,
            Name = req.Name,
            Description = req.Description,
            EventType = string.IsNullOrWhiteSpace(req.EventType) ? EventTypes.Wedding : req.EventType.Trim(),
            IsBuiltin = false,
            IsActive = true,
            Data = JsonSerializer.Serialize(req.Data, Json)
        };
        db.Templates.Add(t);
        await db.SaveChangesAsync();
        await LogAfterAsync("template.create", "template", t.Id, null, new { t.Name });
        return Ok(new { id = t.Id });
    }

    [HttpPut("templates/{id}")]
    public async Task<IActionResult> UpdateTemplate(Guid id, [FromBody] UpdateTemplateRequest req)
    {
        var t = await db.Templates.FindAsync(id);
        if (t is null) return NotFound();
        if (t.IsBuiltin) return BadRequest(new { error = "Cannot modify built-in templates" });
        t.Name = req.Name;
        t.Description = req.Description;
        t.IsActive = req.IsActive;
        if (!string.IsNullOrWhiteSpace(req.EventType)) t.EventType = req.EventType.Trim();
        t.Data = JsonSerializer.Serialize(req.Data, Json);
        Audit?.Add("template.update", "template", t.Id, details: new { t.Name, t.IsActive });
        await db.SaveChangesAsync();
        return Ok();
    }

    [HttpDelete("templates/{id}")]
    public async Task<IActionResult> DeleteTemplate(Guid id)
    {
        var t = await db.Templates.FindAsync(id);
        if (t is null) return NotFound();
        if (t.IsBuiltin) return BadRequest(new { error = "Cannot delete built-in templates" });
        db.Templates.Remove(t);
        Audit?.Add("template.delete", "template", t.Id, details: new { t.Name });
        await db.SaveChangesAsync();
        return NoContent();
    }

    // ── INVITATIONS ──────────────────────────────────────────
    [HttpGet("invitations")]
    public async Task<IActionResult> ListInvitations()
    {
        // Template name/category come from the same projection (EF emits a single LEFT JOIN),
        // so listing invitations never triggers a per-row lookup.
        var rows = await db.Invitations
            .OrderByDescending(i => i.UpdatedAt)
            .Select(i => new InvitationListItem(
                i.Id, i.Slug, i.Title, i.Status.ToString(),
                i.EventDate,
                i.Rsvps.Count,
                i.UpdatedAt,
                i.Template != null ? i.Template.Name : null,
                i.Template != null ? i.Template.EventType : null))
            .ToListAsync();
        return Ok(rows);
    }

    [HttpGet("invitations/{id}")]
    public async Task<IActionResult> GetInvitation(Guid id)
    {
        var inv = await db.Invitations
            .Include(i => i.Sections).ThenInclude(s => s.Locations)
            .Include(i => i.Sections).ThenInclude(s => s.GiftAccounts)
            .FirstOrDefaultAsync(i => i.Id == id);
        if (inv is null) return NotFound();

        return Ok(new InvitationFull(
            inv.Id, inv.Slug, inv.Title, inv.Status.ToString(),
            inv.EventType, inv.EventDate, inv.MaxAttendees, inv.TemplateId,
            inv.UpdatedAt, InvitationDataMapper.ToData(inv),
            inv.PublicToken, inv.SeatingEnabled, inv.ContentVersion));
    }

    [HttpPost("invitations")]
    public async Task<IActionResult> CreateInvitation([FromBody] CreateInvitationRequest req)
    {
        if (!IsValidSlug(req.Slug))
            return BadRequest(new { error = SlugRule });
        if (await db.Invitations.AnyAsync(i => i.Slug == req.Slug))
            return Conflict(new { error = "Slug already exists" });

        var inv = new Invitation
        {
            CreatedBy = CurrentAdminId,
            TemplateId = req.TemplateId,
            Slug = req.Slug,
            Title = req.Title,
            EventType = req.EventType,
            EventDate = req.EventDate.HasValue
                ? DateTime.SpecifyKind(req.EventDate.Value.Date, DateTimeKind.Utc)
                : null,
            Status = InvitationStatus.Draft,
            PublicToken = RandomHex(24)
        };
        InvitationDataMapper.ApplyData(inv, req.Data);
        db.Invitations.Add(inv);
        await db.SaveChangesAsync();
        await LogAfterAsync("invitation.create", "invitation", inv.Id, inv.Id, new { inv.Slug, inv.Title });
        return Ok(new { id = inv.Id, slug = inv.Slug });
    }

    [HttpPut("invitations/{id}")]
    public async Task<IActionResult> UpdateInvitation(Guid id, [FromBody] UpdateInvitationRequest req)
    {
        var inv = await db.Invitations
            .Include(i => i.Sections).ThenInclude(s => s.Locations)
            .Include(i => i.Sections).ThenInclude(s => s.GiftAccounts)
            .FirstOrDefaultAsync(i => i.Id == id);
        if (inv is null) return NotFound();
        if (ContentVersioning.CheckStale(this, inv, req.ExpectedVersion) is { } stale) return stale;

        // Validated only when it changes, so an invitation saved before the rule existed can
        // still be edited without being forced onto a new public address.
        if (inv.Slug != req.Slug && !IsValidSlug(req.Slug))
            return BadRequest(new { error = SlugRule });
        if (inv.Slug != req.Slug && await db.Invitations.AnyAsync(i => i.Slug == req.Slug))
            return Conflict(new { error = "Slug already taken" });

        inv.Title = req.Title;
        inv.Slug = req.Slug;
        inv.EventType = req.EventType;
        inv.EventDate = req.EventDate.HasValue
            ? DateTime.SpecifyKind(req.EventDate.Value.Date, DateTimeKind.Utc)
            : null;
        inv.MaxAttendees = req.MaxAttendees;
        // Null means "leave as it is", so a client that does not send the field cannot switch
        // seating off by omission. Only a Super Admin reaches this endpoint, which is what keeps
        // the flag out of the couple's hands.
        if (req.SeatingEnabled.HasValue) inv.SeatingEnabled = req.SeatingEnabled.Value;
        inv.UpdatedAt = DateTime.UtcNow;
        InvitationDataMapper.ApplyData(inv, req.Data);
        Audit?.Add("invitation.update", "invitation", inv.Id, inv.Id, new { inv.Slug, inv.Title, Status = inv.Status.ToString(), inv.MaxAttendees, inv.SeatingEnabled });
        return await ContentVersioning.SaveAsync(this, db, inv);
    }

    [HttpPost("invitations/{id}/publish")]
    public async Task<IActionResult> Publish(Guid id)
    {
        var inv = await db.Invitations.FindAsync(id);
        if (inv is null) return NotFound();
        inv.Status = InvitationStatus.Published;
        inv.PublishedAt = DateTime.UtcNow;
        inv.UpdatedAt = DateTime.UtcNow;
        Audit?.Add("invitation.publish", "invitation", inv.Id, inv.Id, new { inv.Slug });
        await db.SaveChangesAsync();
        return Ok();
    }

    [HttpPost("invitations/{id}/unpublish")]
    public async Task<IActionResult> Unpublish(Guid id)
    {
        var inv = await db.Invitations.FindAsync(id);
        if (inv is null) return NotFound();
        inv.Status = InvitationStatus.Draft;
        inv.UpdatedAt = DateTime.UtcNow;
        Audit?.Add("invitation.unpublish", "invitation", inv.Id, inv.Id, new { inv.Slug });
        await db.SaveChangesAsync();
        return Ok();
    }

    [HttpDelete("invitations/{id}")]
    public async Task<IActionResult> DeleteInvitation(Guid id, [FromServices] MediaService media)
    {
        var inv = await db.Invitations.FindAsync(id);
        if (inv is null) return NotFound();

        // The invitation points at one of its own uploads (the seating plan) and the uploads point
        // back at the invitation. If both are loaded, EF refuses to order that delete ("circular
        // dependency"), so the link is cleared first — in the same transaction, so a failed delete
        // leaves the seating map exactly as it was. The execution strategy is required for a
        // transaction because connections retry on transient failures (see Program.cs).
        async Task DeleteAsync()
        {
            if (inv.SeatingMapMediaId is not null)
            {
                inv.SeatingMapMediaId = null;
                await db.SaveChangesAsync();
            }
            db.Invitations.Remove(inv);
            // Not linked to the invitation row (it is being deleted); the id is kept in EntityId.
            Audit?.Add("invitation.delete", "invitation", inv.Id, null, new { inv.Slug, inv.Title });
            await db.SaveChangesAsync();
        }

        if (db.Database.IsRelational())
            await db.Database.CreateExecutionStrategy().ExecuteAsync(async () =>
            {
                await using var tx = await db.Database.BeginTransactionAsync();
                await DeleteAsync();
                await tx.CommitAsync();
            });
        else
            await DeleteAsync();   // the unit tests' in-memory provider has no transactions
        // The database cascade removes the media ROWS; the files are ours to remove. Without this
        // a deleted couple's photos stayed on disk indefinitely. After the commit, so a failed
        // delete never leaves rows pointing at files that are gone.
        try { await media.DeleteAllFilesAsync(id); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // The invitation is gone either way; a stuck file is a housekeeping problem, not the
            // admin's, so it is logged rather than turned into an error for a delete that worked.
            HttpContext.RequestServices.GetRequiredService<ILogger<AdminController>>()
                .LogWarning(ex, "Could not remove media files of deleted invitation {Id}", id);
        }
        return NoContent();
    }

    // ── CLIENTS (couple credentials) ─────────────────────────
    [HttpGet("invitations/{id}/client")]
    public async Task<IActionResult> GetClient(Guid id)
    {
        var c = await db.ClientAccounts.FirstOrDefaultAsync(c => c.InvitationId == id);
        if (c is null) return NotFound();
        return Ok(new ClientAccountDto(c.Id, c.InvitationId, c.Email, c.FullName,
            c.Phone, c.IsActive, c.MustChangePassword, c.LastLoginAt, c.CreatedAt));
    }

    [HttpPost("clients")]
    public async Task<IActionResult> CreateClient([FromBody] CreateClientRequest req)
    {
        var email = ContactHelper.NormalizeEmail(req.Email);
        var phone = ContactHelper.NormalizePhone(req.Phone);

        // A client must be reachable by at least one method.
        if (email is null && phone is null)
            return BadRequest(new { error = "Provide at least an email address or a phone number" });
        if (email is not null && !ContactHelper.IsValidEmail(email))
            return BadRequest(new { error = "Please enter a valid email address" });
        if (string.IsNullOrEmpty(req.Password) || req.Password.Length < AuthController.MinPasswordLength)
            return BadRequest(new { error = $"Password must be at least {AuthController.MinPasswordLength} characters" });

        if (await db.ClientAccounts.AnyAsync(c => c.InvitationId == req.InvitationId))
            return Conflict(new { error = "This invitation already has a client account" });
        if (email is not null && await db.ClientAccounts.AnyAsync(c => c.Email == email))
            return Conflict(new { error = "Email already in use" });
        if (phone is not null && await db.ClientAccounts.AnyAsync(c => c.Phone == phone))
            return Conflict(new { error = "Phone number already in use" });

        var client = new ClientAccount
        {
            InvitationId = req.InvitationId,
            CreatedBy = CurrentAdminId,
            Email = email,
            PasswordHash = BCrypt.Net.BCrypt.HashPassword(req.Password),
            FullName = req.FullName,
            Phone = phone,
            MustChangePassword = true
        };
        db.ClientAccounts.Add(client);
        await db.SaveChangesAsync();
        await LogAfterAsync("client.create", "client", client.Id, client.InvitationId, new { hasEmail = client.Email != null, hasPhone = client.Phone != null });
        return Ok(new { id = client.Id });
    }

    [HttpPatch("clients/{id}/credentials")]
    public async Task<IActionResult> UpdateClientCredentials(Guid id, [FromBody] UpdateClientCredentialsRequest req)
    {
        var client = await db.ClientAccounts.FindAsync(id);
        if (client is null) return NotFound();

        // Only touch a contact field when its key was supplied (null = leave unchanged).
        if (req.NewEmail is not null)
        {
            var email = ContactHelper.NormalizeEmail(req.NewEmail);
            if (email is not null)
            {
                if (!ContactHelper.IsValidEmail(email))
                    return BadRequest(new { error = "Please enter a valid email address" });
                if (await db.ClientAccounts.AnyAsync(c => c.Email == email && c.Id != id))
                    return BadRequest(new { error = "Email already in use" });
            }
            client.Email = email;
        }

        if (req.NewPhone is not null)
        {
            var phone = ContactHelper.NormalizePhone(req.NewPhone);
            if (phone is not null && await db.ClientAccounts.AnyAsync(c => c.Phone == phone && c.Id != id))
                return BadRequest(new { error = "Phone number already in use" });
            client.Phone = phone;
        }

        // Never leave a client with no way to log in.
        if (client.Email is null && client.Phone is null)
            return BadRequest(new { error = "A client must keep at least an email or a phone number" });

        if (!string.IsNullOrWhiteSpace(req.NewPassword))
        {
            if (req.NewPassword.Length < 8)
                return BadRequest(new { error = "Password must be at least 8 characters" });
            client.PasswordHash = BCrypt.Net.BCrypt.HashPassword(req.NewPassword);
            client.MustChangePassword = true;
        }

        Audit?.Add("client.credentials", "client", client.Id, client.InvitationId, new { emailChanged = req.NewEmail is not null, phoneChanged = req.NewPhone is not null, passwordReset = !string.IsNullOrWhiteSpace(req.NewPassword) });
        await db.SaveChangesAsync();
        return Ok(new { ok = true });
    }

    // ── RSVPs ────────────────────────────────────────────────
    [HttpGet("invitations/{id}/rsvps")]
    public async Task<IActionResult> GetRsvps(Guid id)
    {
        var rsvps = await db.Rsvps
            .Include(r => r.Guests)
            .Where(r => r.InvitationId == id)
            .OrderByDescending(r => r.CreatedAt)
            .ToListAsync();

        return Ok(rsvps.Select(r => new RsvpDto(
            r.Id, r.Response.ToString(), r.PartySize,
            r.ContactName, r.ContactEmail, r.ContactPhone, r.Message, r.CreatedAt,
            r.Guests.OrderBy(g => g.OrderIndex).Select(g =>
                new RsvpGuestDto(g.FullName, g.AgeGroup, g.MealPreference, g.DietaryRestrictions)).ToList())));
    }

    // ── LANDING PAGE SETTINGS ────────────────────────────────
    [HttpGet("landing-settings")]
    public async Task<IActionResult> GetLandingSettings(CancellationToken ct)
    {
        var s = await db.LandingSettings.OrderBy(x => x.UpdatedAt).FirstOrDefaultAsync(ct);
        return Ok(LandingSettingsMapper.ToDto(s));
    }

    /// <summary>Upserts the single settings row so the landing page picks up the new values.</summary>
    [HttpPut("landing-settings")]
    public async Task<IActionResult> UpdateLandingSettings([FromBody] LandingSettingsDto req, CancellationToken ct)
    {
        // The column limits; exceeding one used to surface as a 500.
        if (Over(req.CompanyEmail, 256) || Over(req.PhoneNumber, 64) || Over(req.WhatsAppNumber, 64)
            || Over(req.CompanyAddress, 512) || Over(req.InstagramUrl, 512) || Over(req.FacebookUrl, 512)
            || Over(req.TikTokUrl, 512) || Over(req.PinterestUrl, 512) || Over(req.MapEmbedUrl, 1024))
            return BadRequest(new { error = "One of the fields is too long." });
        var s = await db.LandingSettings.OrderBy(x => x.UpdatedAt).FirstOrDefaultAsync(ct);
        if (s is null)
        {
            s = new LandingSettings();
            db.LandingSettings.Add(s);
        }
        LandingSettingsMapper.Apply(s, req);
        Audit?.Add("landing.update", "landing", null);
        await db.SaveChangesAsync(ct);
        return Ok(LandingSettingsMapper.ToDto(s));
    }

    /// <summary>
    /// Landing-page demo enquiries. This is the primary notification channel: new leads show up
    /// here (with an unread count) whether or not email delivery is configured or working.
    /// </summary>
    [HttpGet("demo-requests")]
    public async Task<IActionResult> ListDemoRequests(CancellationToken ct)
    {
        var rows = await db.DemoRequests
            .OrderByDescending(r => r.CreatedAt)
            .Take(100)
            .Select(r => new DemoRequestDto(
                r.Id, r.Name, r.EventType, r.Email, r.Phone, r.Company,
                r.Message, r.ReadAt, r.EmailSentAt, r.EmailError, r.CreatedAt))
            .ToListAsync(ct);
        return Ok(new { unread = rows.Count(r => r.ReadAt is null), items = rows });
    }

    /// <summary>
    /// Sends a test email to the configured notification inbox so SMTP settings can be verified
    /// without waiting for a real enquiry. Returns the provider's error verbatim when it fails,
    /// which is what makes an auth misconfiguration diagnosable.
    /// </summary>
    [HttpPost("demo-requests/test-email")]
    public async Task<IActionResult> SendTestEmail(
        [FromServices] IEmailSender email,
        [FromServices] Microsoft.Extensions.Options.IOptions<SmtpOptions> smtp,
        CancellationToken ct)
    {
        if (!email.IsConfigured)
            return BadRequest(new { error = "SMTP is not configured (Smtp:Host is empty)." });

        var settings = await db.LandingSettings.OrderBy(x => x.UpdatedAt).FirstOrDefaultAsync(ct);
        var recipient = ContactHelper.NormalizeEmail(smtp.Value.NotificationRecipient)
                        ?? ContactHelper.NormalizeEmail(settings?.CompanyEmail);
        if (recipient is null)
            return BadRequest(new { error = "No notification recipient is configured." });

        try
        {
            await email.SendAsync(recipient, "Test email — Invitation Platform",
                "This is a test message. If you received it, demo-request notifications are working.",
                ct: ct);
            return Ok(new { ok = true, sentTo = recipient });
        }
        catch (Exception ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Marks one enquiry as read (clears it from the unread badge).</summary>
    [HttpPost("demo-requests/{id:guid}/read")]
    public async Task<IActionResult> MarkDemoRequestRead(Guid id, CancellationToken ct)
    {
        var row = await db.DemoRequests.FirstOrDefaultAsync(r => r.Id == id, ct);
        if (row is null) return NotFound(new { error = "Request not found" });
        row.ReadAt ??= DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        return Ok(new { ok = true });
    }

    /// <summary>Marks every outstanding enquiry as read.</summary>
    [HttpPost("demo-requests/read-all")]
    public async Task<IActionResult> MarkAllDemoRequestsRead(CancellationToken ct)
    {
        var unread = await db.DemoRequests.Where(r => r.ReadAt == null).ToListAsync(ct);
        foreach (var r in unread) r.ReadAt = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        return Ok(new { ok = true, cleared = unread.Count });
    }

    // ── ACTIVITY (team change log) ───────────────────────────
    /// <summary>Most recent team actions, newest first; optionally for one invitation.</summary>
    [HttpGet("audit")]
    public async Task<IActionResult> ListAudit([FromQuery] Guid? invitationId, [FromQuery] int take = 200, CancellationToken ct = default)
    {
        take = Math.Clamp(take, 1, 500);
        var q = db.AuditLog.AsNoTracking().AsQueryable();
        if (invitationId is { } inv) q = q.Where(a => a.InvitationId == inv || a.EntityId == inv);
        var rows = await q.OrderByDescending(a => a.CreatedAt).ThenByDescending(a => a.Id).Take(take)
            .Select(a => new AuditEntryDto(a.Id, a.CreatedAt, a.Action, a.EntityType, a.EntityId, a.InvitationId,
                a.Invitation != null ? a.Invitation.Title : null,
                a.Admin != null ? a.Admin.FullName : null, a.Admin != null ? a.Admin.Email : null,
                a.Details, a.IpAddress))
            .ToListAsync(ct);
        return Ok(rows);
    }

    private static bool Over(string? s, int max) => s is not null && s.Trim().Length > max;

    private const string SlugRule = "The address may only use letters, numbers and - . _ ~ (at most 256 characters).";

    /// <summary>
    /// Same character class the /invite and page rewrites accept, so every slug saved is one the
    /// public URL can actually reach.
    /// </summary>
    public static bool IsValidSlug(string? slug) =>
        !string.IsNullOrEmpty(slug) && slug.Length <= 256 && slug.Trim('.').Length > 0
        && slug.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '.' or '_' or '~');

    private static string RandomHex(int bytes)
    {
        var buf = new byte[bytes];
        RandomNumberGenerator.Fill(buf);
        return Convert.ToHexString(buf).ToLowerInvariant();
    }
}
