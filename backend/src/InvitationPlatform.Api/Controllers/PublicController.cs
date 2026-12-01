using InvitationPlatform.Api.Auth;
using InvitationPlatform.Api.Dtos;
using InvitationPlatform.Api.Services;
using InvitationPlatform.Api.Services.Email;
using InvitationPlatform.Api.Services.Media;
using InvitationPlatform.Domain.Entities;
using InvitationPlatform.Domain.Enums;
using InvitationPlatform.Infrastructure.Data;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace InvitationPlatform.Api.Controllers;

[ApiController]
[Route("api/public")]
[AllowAnonymous]
public class PublicController(AppDbContext db, MediaService media) : ControllerBase
{
    /// <summary>
    /// Receives a "Request a Demo" enquiry from the landing page and emails it to the address
    /// configured in Admin → Landing Page Contact Details.
    ///
    /// The enquiry is saved first and the email attempted second, so a mail outage degrades to
    /// "recorded but not emailed" rather than losing the lead. The visitor gets a success response
    /// as soon as the enquiry is safely stored — they should never see our mail problems.
    /// </summary>
    [HttpPost("demo-request")]
    [EnableRateLimiting(RateLimitPolicies.DemoRequest)]
    public async Task<IActionResult> SubmitDemoRequest(
        [FromBody] DemoRequestSubmission req, [FromServices] IEmailSender email,
        [FromServices] IOptions<SmtpOptions> smtp, CancellationToken ct)
    {
        var name    = req.Name?.Trim();
        var mail    = ContactHelper.NormalizeEmail(req.Email);
        var phone   = req.Phone?.Trim();
        var company = req.Company?.Trim();
        var message = req.Message?.Trim();
        var evt     = req.EventType?.Trim();

        // Server-side validation — the browser form is a convenience, not a guarantee.
        if (string.IsNullOrWhiteSpace(name))
            return BadRequest(new { error = "Please tell us your name." });
        if (name.Length > 256)
            return BadRequest(new { error = "Name is too long." });
        if (mail is null && string.IsNullOrWhiteSpace(phone))
            return BadRequest(new { error = "Please leave an email address or a phone number so we can reply." });
        if (mail is not null && !ContactHelper.IsValidEmail(mail))
            return BadRequest(new { error = "Please enter a valid email address." });
        if (message is { Length: > 4000 })
            return BadRequest(new { error = "Message is too long." });
        // The column limits. Exceeding one used to fail the INSERT with a 500 — and lose the lead.
        if (mail is { Length: > 256 })
            return BadRequest(new { error = "Email address is too long." });
        if (phone is { Length: > 64 })
            return BadRequest(new { error = "Phone number is too long." });
        if (company is { Length: > 256 })
            return BadRequest(new { error = "Company name is too long." });
        if (evt is { Length: > 64 })
            return BadRequest(new { error = "Event type is too long." });
        if (string.IsNullOrEmpty(phone)) phone = null;
        if (string.IsNullOrEmpty(company)) company = null;
        if (string.IsNullOrEmpty(evt)) evt = null;

        var entity = new DemoRequest
        {
            Name = name,
            EventType = evt,
            Email = mail,
            Phone = phone,
            Company = company,
            Message = message,
            IpAddress = HttpContext.Connection.RemoteIpAddress?.ToString()
        };
        db.DemoRequests.Add(entity);
        await db.SaveChangesAsync(ct);

        // Prefer the dedicated internal inbox; only fall back to the public contact address if no
        // notification recipient was configured. The enquiry is already saved either way — the
        // admin panel shows it as unread regardless of whether email is set up at all.
        var settings = await db.LandingSettings.OrderBy(x => x.UpdatedAt).FirstOrDefaultAsync(ct);
        var recipient = ContactHelper.NormalizeEmail(smtp.Value.NotificationRecipient)
                        ?? ContactHelper.NormalizeEmail(settings?.CompanyEmail);

        if (!email.IsConfigured)
            entity.EmailError = "Email notifications are not configured; the request is available in the admin panel.";
        else if (recipient is null)
            entity.EmailError = "No notification recipient is configured; the request is available in the admin panel.";
        else
        {
            try
            {
                var body =
                    $"New demo request from the website\n\n" +
                    $"Name:    {name}\n" +
                    $"Event:   {evt ?? "-"}\n" +
                    $"Email:   {mail ?? "-"}\n" +
                    $"Phone:   {phone ?? "-"}\n" +
                    $"Company: {company ?? "-"}\n\n" +
                    $"Message:\n{(string.IsNullOrWhiteSpace(message) ? "-" : message)}\n\n" +
                    $"Received: {entity.CreatedAt:u}";
                await email.SendAsync(recipient, $"Demo request — {name}", body, replyTo: mail, ct: ct);
                entity.EmailSentAt = DateTime.UtcNow;
            }
            catch (Exception ex)
            {
                // Never surface mail-server details to an anonymous caller.
                entity.EmailError = ex.Message.Length > 1000 ? ex.Message[..1000] : ex.Message;
            }
        }

        await db.SaveChangesAsync(ct);
        return Ok(new { ok = true });
    }

    /// <summary>
    /// Contact details for the landing page. Anonymous by design — these are the values the
    /// business wants shown publicly. Blank fields are returned as null and hidden by the page.
    /// </summary>
    [HttpGet("landing-settings")]
    public async Task<IActionResult> GetLandingSettings(CancellationToken ct)
    {
        var s = await db.LandingSettings.OrderBy(x => x.UpdatedAt).FirstOrDefaultAsync(ct);
        return Ok(LandingSettingsMapper.ToDto(s));
    }

    /// <summary>
    /// Streams a user-uploaded media file. Media is immutable once created (content-addressed),
    /// so it is served with a long immutable cache header and supports range requests for
    /// video/audio seeking. Served under /api/* so the existing frontend proxy covers it.
    /// </summary>
    [HttpGet("media/{id:guid}")]
    public async Task<IActionResult> GetMedia(Guid id, CancellationToken ct)
    {
        var opened = await media.OpenAsync(id, ct);
        if (opened is null) return NotFound();
        var (meta, stream) = opened.Value;
        Response.Headers.CacheControl = "public, max-age=31536000, immutable";
        return File(stream, meta.ContentType, enableRangeProcessing: true);
    }

    /// <summary>Loads a published invitation by slug or public token.</summary>
    [HttpGet("invitations/{key}")]
    public async Task<IActionResult> GetInvitation(string key)
    {
        // Slug lookups require Published; the secret PublicToken also resolves
        // drafts so the admin/couple can preview before publishing.
        var inv = await db.Invitations
            .Include(i => i.Template)
            .Include(i => i.Sections).ThenInclude(s => s.Locations)
            .Include(i => i.Sections).ThenInclude(s => s.GiftAccounts)
            .FirstOrDefaultAsync(i =>
                (i.Slug == key && i.Status == InvitationStatus.Published)
                || i.PublicToken == key);

        if (inv is null) return NotFound(new { error = "Invitation not found" });

        // Derive a URL-safe key from the template name, e.g. "Classic Wedding" → "classic-wedding"
        var templateKey = inv.Template is not null
            ? inv.Template.Name.ToLowerInvariant().Replace(' ', '-')
            : "serene-beige";
        // Event category drives the template folder (/templates/<category>/<key>/).
        var templateCategory = EventTypes.ToKey(inv.Template?.EventType);

        var data = InvitationDataMapper.ToData(inv);
        return Ok(new
        {
            id = inv.Id,
            slug = inv.Slug,
            title = inv.Title,
            eventDate = inv.EventDate,
            templateKey,
            templateCategory,
            data
        });
    }

    /// <summary>
    /// Resolves a personal guest link to its invitation + guest info.
    /// <paramref name="key"/> is the name-based slug (e.g. "charbel-nahhas"); the older
    /// random token is still accepted so links shared before this change keep working.
    /// Guests never type their name.
    /// </summary>
    [HttpGet("guest/{key}")]
    public async Task<IActionResult> GetByGuestKey(string key)
    {
        // Name-based links can be guessed; see GuestLinkGuard for why only misses are counted.
        var guard = HttpContext?.RequestServices?.GetService<GuestLinkGuard>();
        var ip = HttpContext?.Connection.RemoteIpAddress?.ToString();
        if (guard?.IsBlocked(ip) == true) return TooManyLinkGuesses();

        var guest = await db.Guests
            .Include(g => g.Invitation).ThenInclude(i => i.Template)
            .Include(g => g.Invitation).ThenInclude(i => i.Sections).ThenInclude(s => s.Locations)
            .Include(g => g.Invitation).ThenInclude(i => i.Sections).ThenInclude(s => s.GiftAccounts)
            .FirstOrDefaultAsync(g => (g.Slug == key || g.Token == key)
                                      && g.Invitation.Status == InvitationStatus.Published);
        if (guest is null)
        {
            guard?.RecordMiss(ip);
            return NotFound(new { error = "Invitation not found" });
        }

        var inv = guest.Invitation;
        var templateKey = inv.Template is not null
            ? inv.Template.Name.ToLowerInvariant().Replace(' ', '-')
            : "serene-beige";
        // Event category drives the template folder (/templates/<category>/<key>/).
        var templateCategory = EventTypes.ToKey(inv.Template?.EventType);

        return Ok(new
        {
            id = inv.Id,
            slug = inv.Slug,
            title = inv.Title,
            eventDate = inv.EventDate,
            templateKey,
            templateCategory,
            data = InvitationDataMapper.ToData(inv),
            guest = new
            {
                name = guest.Name,
                slug = guest.Slug,
                maxAttendees = guest.MaxAttendees,
                selectedAttendees = guest.SelectedAttendees,
                status = guest.Status.ToString()
            }
        });
    }

    /// <summary>Submits an RSVP from a guest (no auth).</summary>
    [HttpPost("invitations/{slug}/rsvp")]
    [EnableRateLimiting(RateLimitPolicies.PublicWrite)]
    public async Task<IActionResult> SubmitRsvp(string slug, [FromBody] SubmitRsvpRequest req)
    {
        var inv = await db.Invitations
            .FirstOrDefaultAsync(i => i.Slug == slug && i.Status == InvitationStatus.Published);
        if (inv is null) return NotFound(new { error = "Invitation not found" });

        if (RsvpProblem(req) is { } problem) return BadRequest(new { error = problem });

        // Accept only the literal "yes"/"no" — Enum.TryParse would otherwise let numeric
        // strings like "5" through and silently treat them as a decline.
        RsvpResponse response;
        switch ((req.Response ?? "").Trim().ToLowerInvariant())
        {
            case "yes": response = RsvpResponse.Yes; break;
            case "no":  response = RsvpResponse.No;  break;
            default: return BadRequest(new { error = "Response must be 'yes' or 'no'" });
        }

        // An acceptance must bring at least one attendee (guards against 0 / negative payloads).
        if (response == RsvpResponse.Yes && req.PartySize < 1)
            return BadRequest(new { error = "Please select at least 1 attendee" });

        // Personal link: the guest's own allowance takes precedence over the
        // invitation-wide cap, and the guest record is updated with the reply.
        // The key may be the name-based slug or the legacy random token.
        Guest? guest = null;
        if (!string.IsNullOrEmpty(req.GuestToken))
        {
            // The RSVP endpoint is a second way to test whether a guest link exists, so it shares
            // the guard with the lookup above.
            var guard = HttpContext?.RequestServices?.GetService<GuestLinkGuard>();
            var ip = HttpContext?.Connection.RemoteIpAddress?.ToString();
            if (guard?.IsBlocked(ip) == true) return TooManyLinkGuesses();
            guest = await db.Guests.FirstOrDefaultAsync(g =>
                (g.Slug == req.GuestToken || g.Token == req.GuestToken) && g.InvitationId == inv.Id);
            if (guest is null)
            {
                guard?.RecordMiss(ip);
                return BadRequest(new { error = "This invitation link is no longer valid" });
            }
            if (response == RsvpResponse.Yes && req.PartySize > guest.MaxAttendees)
                return BadRequest(new { error = $"Party size cannot exceed {guest.MaxAttendees}" });
        }
        else if (response == RsvpResponse.Yes && req.PartySize > AnonymousPartyCap(inv.MaxAttendees))
        {
            return BadRequest(new { error = $"Party size cannot exceed {AnonymousPartyCap(inv.MaxAttendees)}" });
        }

        // A declining guest brings zero attendees, regardless of what was submitted.
        var partySize = response == RsvpResponse.Yes ? req.PartySize : 0;

        // One guest = one RSVP record. For a personal link we reuse the guest's existing
        // record (created via any earlier link/token, or a pre-slug anonymous row that
        // matched their name) so re-submissions OVERWRITE instead of piling up.
        Rsvp? rsvp = null;
        if (guest is not null)
        {
            var priorForGuest = await db.Rsvps
                .Include(r => r.Guests)
                .Where(r => r.InvitationId == inv.Id
                            && (r.GuestId == guest.Id
                                || (r.GuestId == null && r.ContactName == guest.Name)))
                .OrderByDescending(r => r.CreatedAt)
                .ToListAsync();

            if (priorForGuest.Count > 0)
            {
                rsvp = priorForGuest[0];
                // Drop any stray duplicates from before this fix so the count is exactly one.
                if (priorForGuest.Count > 1)
                    db.Rsvps.RemoveRange(priorForGuest.Skip(1));
            }
        }

        if (rsvp is null)
        {
            rsvp = new Rsvp
            {
                InvitationId = inv.Id,
                GuestId = guest?.Id,
                IpAddress = HttpContext.Connection.RemoteIpAddress?.ToString(),
                UserAgent = Truncate(Request.Headers.UserAgent.ToString(), 512)
            };
            db.Rsvps.Add(rsvp);
        }

        rsvp.GuestId = guest?.Id;
        rsvp.Response = response;
        rsvp.PartySize = partySize;
        // Always keep a display name on the RSVP. A decline sends no per-attendee rows, so the
        // dashboard falls back to ContactName — it must never be blank when we know the guest.
        //
        // When the RSVP arrives through a personal link the identity is OURS, not the browser's:
        // the guest-list name always wins so a tampered request cannot re-attribute the reply to
        // someone else. Only anonymous submissions may supply their own name.
        var submittedName = req.ContactName?.Trim();
        rsvp.ContactName = guest is not null
            ? guest.Name
            : (string.IsNullOrEmpty(submittedName) ? null : submittedName);
        rsvp.ContactEmail = Blank(req.ContactEmail);
        rsvp.ContactPhone = Blank(req.ContactPhone);
        rsvp.Message = Blank(req.Message);

        // Replace the per-attendee name rows with the latest submission.
        rsvp.Guests.Clear();
        foreach (var (g, i) in (req.Guests ?? []).Select((g, i) => (g, i)))
        {
            rsvp.Guests.Add(new RsvpGuest
            {
                OrderIndex = i,
                FullName = g.FullName,
                AgeGroup = g.AgeGroup,
                MealPreference = g.MealPreference,
                DietaryRestrictions = g.DietaryRestrictions
            });
        }

        if (guest is not null)
        {
            guest.Status = response == RsvpResponse.Yes ? GuestRsvpStatus.Accepted : GuestRsvpStatus.NotAccepted;
            guest.SelectedAttendees = partySize;
            guest.RespondedAt = DateTime.UtcNow;
            guest.UpdatedAt = DateTime.UtcNow;
        }

        await db.SaveChangesAsync();
        return Ok(new { ok = true, rsvpId = rsvp.Id });
    }

    // ── RSVP input bounds ────────────────────────────────────
    // The endpoint is anonymous, so every list and string is bounded here: oversized values used
    // to reach the database and fail with a 500, and unbounded ones filled it.

    /// <summary>Largest party any RSVP may bring, whatever the invitation says.</summary>
    public const int AbsolutePartyCap = 100;
    private const int MaxMessageLength = 4000;

    /// <summary>
    /// The party-size ceiling for an RSVP made without a personal link. A non-positive invitation
    /// cap means "no per-RSVP limit" — but never more than <see cref="AbsolutePartyCap"/>.
    /// </summary>
    public static int AnonymousPartyCap(int invitationMax) =>
        invitationMax > 0 ? Math.Min(invitationMax, AbsolutePartyCap) : AbsolutePartyCap;

    /// <summary>A user-facing reason the payload is unacceptable, or null.</summary>
    public static string? RsvpProblem(SubmitRsvpRequest req)
    {
        if (req.PartySize < 0 || req.PartySize > AbsolutePartyCap)
            return $"Party size must be between 0 and {AbsolutePartyCap}";
        var guests = req.Guests ?? [];
        if (guests.Count > AbsolutePartyCap) return "Too many attendees in one reply";
        if (req.ContactName is { Length: > 256 }) return "Name is too long";
        if (req.ContactEmail is { Length: > 256 }) return "Email address is too long";
        if (req.ContactPhone is { Length: > 64 }) return "Phone number is too long";
        if (req.Message is { Length: > MaxMessageLength }) return $"Message must be at most {MaxMessageLength} characters";
        if (req.GuestToken is { Length: > 200 }) return "This invitation link is no longer valid";
        foreach (var g in guests)
        {
            if (g is null || string.IsNullOrWhiteSpace(g.FullName)) return "Every attendee needs a name";
            if (g.FullName.Length > 256) return "An attendee name is too long";
            if (g.AgeGroup is { Length: > 32 } || g.MealPreference is { Length: > 128 }
                || g.DietaryRestrictions is { Length: > 512 })
                return "An attendee detail is too long";
        }
        return null;
    }

    private ObjectResult TooManyLinkGuesses()
    {
        Response.Headers.RetryAfter = ((int)GuestLinkGuard.Window.TotalSeconds).ToString();
        return StatusCode(StatusCodes.Status429TooManyRequests,
            new { error = "Too many attempts. Please wait a few minutes and try again." });
    }

    private static string? Blank(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim();
    private static string Truncate(string s, int max) => s.Length <= max ? s : s[..max];
}
