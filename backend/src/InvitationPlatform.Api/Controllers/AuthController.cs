using System.Security.Cryptography;
using System.Text;
using InvitationPlatform.Api.Auth;
using InvitationPlatform.Api.Dtos;
using InvitationPlatform.Api.Services;
using InvitationPlatform.Api.Services.Email;
using InvitationPlatform.Domain.Entities;
using InvitationPlatform.Infrastructure.Data;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace InvitationPlatform.Api.Controllers;

[ApiController]
[Route("api/auth")]
[EnableRateLimiting(RateLimitPolicies.Auth)]
public class AuthController(AppDbContext db, JwtTokenService jwt) : ControllerBase
{
    /// <summary>Shortest password accepted anywhere a password is set.</summary>
    public const int MinPasswordLength = 8;
    private const int MaxPasswordLength = 128;   // bcrypt only reads 72 bytes; refuse giant bodies

    /// <summary>How long an email-change confirmation link stays valid.</summary>
    public static readonly TimeSpan EmailChangeLifetime = TimeSpan.FromHours(24);

    /// <summary>
    /// A real bcrypt hash of a random string, verified against when no account matches, so an
    /// unknown email costs the same time as a wrong password and response timing does not reveal
    /// which emails have accounts.
    /// </summary>
    private static readonly string DummyHash = BCrypt.Net.BCrypt.HashPassword(Guid.NewGuid().ToString());

    private static string? PasswordProblem(string? password) =>
        string.IsNullOrEmpty(password) || password.Length < MinPasswordLength
            ? $"New password must be at least {MinPasswordLength} characters"
            : password.Length > MaxPasswordLength ? "New password is too long" : null;

    private AuditLogger? Audit => HttpContext?.RequestServices?.GetService<AuditLogger>();

    private LoginGuard? Guard => HttpContext?.RequestServices?.GetService<LoginGuard>();
    private string? CallerIp => HttpContext?.Connection.RemoteIpAddress?.ToString();

    /// <summary>
    /// The refusal for a sign-in paused by <see cref="LoginGuard"/>. Checked BEFORE the password,
    /// so a paused guesser learns nothing more, however many attempts they send.
    /// </summary>
    private IActionResult? Paused(string account)
    {
        if (Guard?.RetryAfter(account, CallerIp) is not { } wait) return null;
        var minutes = Math.Max(1, (int)Math.Ceiling(wait.TotalMinutes));
        Response.Headers.RetryAfter = ((int)Math.Ceiling(wait.TotalSeconds)).ToString();
        return StatusCode(StatusCodes.Status429TooManyRequests, new
        {
            error = $"Too many wrong passwords. Please wait {minutes} minute{(minutes == 1 ? "" : "s")} and try again."
        });
    }

    private string AdminToken(AdminAccount a) =>
        jwt.CreateToken(a.Id, a.Email, a.IsSuperAdmin ? "SuperAdmin" : "Admin", a.FullName, passwordHash: a.PasswordHash);

    private string ClientToken(ClientAccount c) =>
        jwt.CreateToken(c.Id, c.Email ?? c.Phone ?? "", "Client", c.FullName, c.InvitationId,
            passwordHash: c.PasswordHash, mustChangePassword: c.MustChangePassword);

    /// <summary>
    /// Starts a browser session: the token goes into the HttpOnly cookie and is returned in the
    /// body only to API clients that asked for it (see <see cref="AuthCookies"/>).
    /// </summary>
    private string? Issue(string cookie, string token)
    {
        if (HttpContext is not null) AuthCookies.Set(Response, cookie, token, jwt.ExpiryMinutes);
        return AuthCookies.WantsBearer(HttpContext) ? token : null;
    }

    // ── Sign in / out ────────────────────────────────────────

    [HttpPost("admin/login")]
    [AllowAnonymous]
    public async Task<IActionResult> AdminLogin([FromBody] LoginRequest req)
    {
        // Emails are compared case-insensitively and trimmed — the same rule the change-email
        // endpoint and the seeder use — so "Admin@x.com " and "admin@x.com" are one account.
        var email = ContactHelper.NormalizeEmail(req.Email) ?? "";
        var account = "admin:" + email;
        if (Paused(account) is { } paused) return paused;
        var admin = await db.AdminAccounts
            .FirstOrDefaultAsync(a => a.Email.ToLower() == email && a.IsActive);

        if (!BCrypt.Net.BCrypt.Verify(req.Password ?? "", admin?.PasswordHash ?? DummyHash) || admin is null)
        {
            Guard?.RecordFailure(account, CallerIp);
            // Failed team sign-ins are worth seeing (someone trying the admin panel). The address
            // typed is kept, truncated; the password never is.
            if (Audit is { } audit)
            {
                audit.Add("admin.login_failed", "admin", admin?.Id, details: new { email = email.Length > 256 ? email[..256] : email });
                await db.SaveChangesAsync();
            }
            return Unauthorized(new { error = "Invalid credentials" });
        }

        Guard?.RecordSuccess(account, CallerIp);
        Audit?.Add("admin.login", "admin", admin.Id, adminId: admin.Id);
        admin.LastLoginAt = DateTime.UtcNow;
        await db.SaveChangesAsync();

        // Super Admins get the elevated role that unlocks the /admin section; every other
        // admin authenticates but stays on the ordinary "Admin" role (no /admin access).
        var role = admin.IsSuperAdmin ? "SuperAdmin" : "Admin";
        return Ok(new LoginResponse(Issue(AuthCookies.Admin, AdminToken(admin)), role, admin.FullName, false));
    }

    [HttpPost("client/login")]
    [AllowAnonymous]
    public async Task<IActionResult> ClientLogin([FromBody] LoginRequest req)
    {
        // A single login field accepts either an email or a phone number; we detect which and
        // look up the matching account. (LoginRequest.Email carries whatever the user typed.)
        var identifier = req.Email?.Trim() ?? "";
        ClientAccount? client;
        // Counted under the normalised form, so "+961 81 727 597" and "+96181727597" (or two
        // spellings of one email) share one count rather than doubling the guesses allowed.
        string account;
        if (ContactHelper.LooksLikeEmail(identifier))
        {
            var email = ContactHelper.NormalizeEmail(identifier);
            account = "client:" + email;
            if (Paused(account) is { } paused) return paused;
            client = await db.ClientAccounts.FirstOrDefaultAsync(c => c.Email == email && c.IsActive);
        }
        else
        {
            var phone = ContactHelper.NormalizePhone(identifier);
            account = "client:" + (phone ?? identifier.ToLowerInvariant());
            if (Paused(account) is { } paused) return paused;
            client = phone is null ? null
                : await db.ClientAccounts.FirstOrDefaultAsync(c => c.Phone == phone && c.IsActive);
        }

        if (!BCrypt.Net.BCrypt.Verify(req.Password ?? "", client?.PasswordHash ?? DummyHash) || client is null)
        {
            Guard?.RecordFailure(account, CallerIp);
            return Unauthorized(new { error = "Invalid credentials" });
        }
        Guard?.RecordSuccess(account, CallerIp);

        client.LastLoginAt = DateTime.UtcNow;
        await db.SaveChangesAsync();

        return Ok(new LoginResponse(Issue(AuthCookies.Client, ClientToken(client)), "Client", client.FullName, client.MustChangePassword));
    }

    /// <summary>Ends the browser session. Anonymous, so it works even after the token expired.</summary>
    [HttpPost("admin/logout")]
    [AllowAnonymous]
    [DisableRateLimiting]   // signing out costs nothing and must never use up sign-in attempts
    public IActionResult AdminLogout() { AuthCookies.Clear(Response, AuthCookies.Admin); return Ok(new { ok = true }); }

    [HttpPost("client/logout")]
    [AllowAnonymous]
    [DisableRateLimiting]
    public IActionResult ClientLogout() { AuthCookies.Clear(Response, AuthCookies.Client); return Ok(new { ok = true }); }

    // ── Passwords ────────────────────────────────────────────

    /// <summary>
    /// Changing the password ends every other session (their tokens carry the old stamp), so the
    /// caller is given a fresh session.
    /// </summary>
    [HttpPost("client/change-password")]
    [Authorize(Roles = "Client")]
    public async Task<IActionResult> ChangeClientPassword([FromBody] ChangePasswordRequest req)
    {
        var clientId = Guid.Parse(User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)!.Value);
        var client = await db.ClientAccounts.FindAsync(clientId);
        if (client is null) return Unauthorized();

        // First-time forced change skips current-password verification
        if (!client.MustChangePassword)
        {
            if (string.IsNullOrEmpty(req.CurrentPassword))
                return BadRequest(new { error = "Current password is required" });
            if (!BCrypt.Net.BCrypt.Verify(req.CurrentPassword, client.PasswordHash))
                return BadRequest(new { error = "Current password is incorrect" });
        }

        if (PasswordProblem(req.NewPassword) is { } problem)
            return BadRequest(new { error = problem });

        client.PasswordHash = BCrypt.Net.BCrypt.HashPassword(req.NewPassword);
        client.MustChangePassword = false;
        await db.SaveChangesAsync();
        return Ok(new { ok = true, token = Issue(AuthCookies.Client, ClientToken(client)) });
    }

    [HttpPost("admin/change-password")]
    [Authorize(Roles = "Admin,SuperAdmin")]
    public async Task<IActionResult> ChangeAdminPassword([FromBody] ChangePasswordRequest req)
    {
        var adminId = Guid.Parse(User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)!.Value);
        var admin = await db.AdminAccounts.FindAsync(adminId);
        if (admin is null) return Unauthorized();

        if (string.IsNullOrEmpty(req.CurrentPassword))
            return BadRequest(new { error = "Current password is required" });
        if (!BCrypt.Net.BCrypt.Verify(req.CurrentPassword, admin.PasswordHash))
            return BadRequest(new { error = "Current password is incorrect" });
        if (PasswordProblem(req.NewPassword) is { } problem)
            return BadRequest(new { error = problem });

        admin.PasswordHash = BCrypt.Net.BCrypt.HashPassword(req.NewPassword);
        admin.UpdatedAt = DateTime.UtcNow;
        Audit?.Add("admin.password_change", "admin", admin.Id);
        await db.SaveChangesAsync();
        return Ok(new { ok = true, token = Issue(AuthCookies.Admin, AdminToken(admin)) });
    }

    // ── Email changes, confirmed from the new inbox ──────────
    //
    // A changed sign-in email used to apply at once, so a typo left the account tied to an
    // address nobody reads. Now the new address must prove it works: it receives a link, and the
    // change applies only when that link is opened (within 24 hours). The old address, when
    // there is one, is told a change was asked for. A planner changing a couple's address from
    // the admin panel is unaffected (AdminController.UpdateClientCredentials).

    [HttpPost("client/change-email")]
    [Authorize(Roles = "Client")]
    public async Task<IActionResult> ChangeClientEmail([FromBody] ChangeEmailRequest req,
        [FromServices] IEmailSender mail, [FromServices] IConfiguration config)
    {
        var clientId = Guid.Parse(User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)!.Value);
        var client = await db.ClientAccounts.FindAsync(clientId);
        if (client is null) return Unauthorized();

        if (string.IsNullOrEmpty(req.CurrentPassword) || !BCrypt.Net.BCrypt.Verify(req.CurrentPassword, client.PasswordHash))
            return BadRequest(new { error = "Current password is incorrect" });
        if (NewEmailProblem(req.NewEmail, out var email) is { } problem) return BadRequest(new { error = problem });
        if (email == client.Email) return BadRequest(new { error = "That is already your email address" });
        if (await db.ClientAccounts.AnyAsync(c => c.Email == email && c.Id != clientId))
            return BadRequest(new { error = "Email already in use" });
        if (!mail.IsConfigured)
            return BadRequest(new { error = "Email changes are confirmed by email, which is not set up yet. Please ask your planner to change it for you." });

        var token = NewEmailToken(out var hash);
        client.PendingEmail = email;
        client.EmailChangeTokenHash = hash;
        client.EmailChangeExpiresAt = DateTime.UtcNow + EmailChangeLifetime;
        await db.SaveChangesAsync();

        if (!await SendConfirmationAsync(mail, config, email, client.Email, token, client.FullName))
        {
            client.PendingEmail = null; client.EmailChangeTokenHash = null; client.EmailChangeExpiresAt = null;
            await db.SaveChangesAsync();
            return StatusCode(StatusCodes.Status502BadGateway, new { error = "The confirmation email could not be sent. Please try again later." });
        }
        return Ok(new { ok = true, pending = true, sentTo = email });
    }

    [HttpPost("admin/change-email")]
    [Authorize(Roles = "Admin,SuperAdmin")]
    public async Task<IActionResult> ChangeAdminEmail([FromBody] ChangeEmailRequest req,
        [FromServices] IEmailSender mail, [FromServices] IConfiguration config)
    {
        var adminId = Guid.Parse(User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)!.Value);
        var admin = await db.AdminAccounts.FindAsync(adminId);
        if (admin is null) return Unauthorized();

        if (string.IsNullOrEmpty(req.CurrentPassword) || !BCrypt.Net.BCrypt.Verify(req.CurrentPassword, admin.PasswordHash))
            return BadRequest(new { error = "Current password is incorrect" });
        if (NewEmailProblem(req.NewEmail, out var email) is { } problem) return BadRequest(new { error = problem });
        if (email == admin.Email.ToLowerInvariant()) return BadRequest(new { error = "That is already your email address" });
        if (await db.AdminAccounts.AnyAsync(a => a.Email.ToLower() == email && a.Id != adminId))
            return BadRequest(new { error = "Email already in use" });
        if (!mail.IsConfigured)
            return BadRequest(new { error = "Email changes are confirmed by email, which is not set up on this server (Smtp settings)." });

        var token = NewEmailToken(out var hash);
        admin.PendingEmail = email;
        admin.EmailChangeTokenHash = hash;
        admin.EmailChangeExpiresAt = DateTime.UtcNow + EmailChangeLifetime;
        Audit?.Add("admin.email_change_requested", "admin", admin.Id, details: new { from = admin.Email, to = email });
        await db.SaveChangesAsync();

        if (!await SendConfirmationAsync(mail, config, email, admin.Email, token, admin.FullName))
        {
            admin.PendingEmail = null; admin.EmailChangeTokenHash = null; admin.EmailChangeExpiresAt = null;
            await db.SaveChangesAsync();
            return StatusCode(StatusCodes.Status502BadGateway, new { error = "The confirmation email could not be sent. Check the email settings and try again." });
        }
        return Ok(new { ok = true, pending = true, sentTo = email });
    }

    /// <summary>Applies a pending email change from the link in the confirmation email.</summary>
    [HttpPost("confirm-email")]
    [AllowAnonymous]
    public async Task<IActionResult> ConfirmEmail([FromBody] ConfirmEmailRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.Token) || req.Token.Length > 200)
            return BadRequest(new { error = "This confirmation link is not valid." });
        var hash = HashToken(req.Token.Trim());
        var now = DateTime.UtcNow;

        var client = await db.ClientAccounts.FirstOrDefaultAsync(c => c.EmailChangeTokenHash == hash);
        if (client is not null)
        {
            if (client.EmailChangeExpiresAt < now || client.PendingEmail is null) return Expired();
            var email = client.PendingEmail;
            if (await db.ClientAccounts.AnyAsync(c => c.Email == email && c.Id != client.Id))
                return BadRequest(new { error = "That email address is now used by another account." });
            client.Email = email;
            client.PendingEmail = null; client.EmailChangeTokenHash = null; client.EmailChangeExpiresAt = null;
            await db.SaveChangesAsync();
            return Ok(new { ok = true, email, role = "Client" });
        }

        var admin = await db.AdminAccounts.FirstOrDefaultAsync(a => a.EmailChangeTokenHash == hash);
        if (admin is not null)
        {
            if (admin.EmailChangeExpiresAt < now || admin.PendingEmail is null) return Expired();
            var email = admin.PendingEmail;
            if (await db.AdminAccounts.AnyAsync(a => a.Email.ToLower() == email && a.Id != admin.Id))
                return BadRequest(new { error = "That email address is now used by another account." });
            Audit?.Add("admin.email_change", "admin", admin.Id, details: new { from = admin.Email, to = email }, adminId: admin.Id);
            admin.Email = email;
            admin.PendingEmail = null; admin.EmailChangeTokenHash = null; admin.EmailChangeExpiresAt = null;
            admin.UpdatedAt = now;
            await db.SaveChangesAsync();
            return Ok(new { ok = true, email, role = admin.IsSuperAdmin ? "SuperAdmin" : "Admin" });
        }

        return BadRequest(new { error = "This confirmation link is not valid, or it was already used." });
    }

    private ObjectResult Expired() =>
        BadRequest(new { error = "This confirmation link has expired. Please ask for the change again." });

    private static string? NewEmailProblem(string? raw, out string email)
    {
        email = ContactHelper.NormalizeEmail(raw) ?? "";
        if (email.Length == 0) return "New email is required";
        if (!ContactHelper.IsValidEmail(email) || email.Length > 256) return "Please enter a valid email address";
        return null;
    }

    /// <summary>A 256-bit random token for the link; only its SHA-256 is stored.</summary>
    private static string NewEmailToken(out string hash)
    {
        var token = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).Replace('+', '-').Replace('/', '_').TrimEnd('=');
        hash = HashToken(token);
        return token;
    }

    private static string HashToken(string token) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token))).ToLowerInvariant();

    /// <summary>
    /// Mails the link to the new address and a heads-up to the old one. The token travels in the
    /// URL fragment (#…), which browsers never send to a server, so it cannot land in access logs
    /// or a Referer header; the confirmation page reads it and posts it back.
    /// </summary>
    private async Task<bool> SendConfirmationAsync(IEmailSender mail, IConfiguration config,
        string newEmail, string? oldEmail, string token, string? name)
    {
        var baseUrl = (config["App:PublicBaseUrl"] ?? "").TrimEnd('/');
        if (baseUrl.Length == 0) baseUrl = $"{Request.Scheme}://{Request.Host}";
        var link = $"{baseUrl}/confirm-email#{token}";
        var hello = string.IsNullOrWhiteSpace(name) ? "Hello," : $"Hello {name},";
        try
        {
            await mail.SendAsync(newEmail, "Confirm your new email address",
                $"{hello}\n\nPlease confirm that you want to sign in to Digital Invites with this email address:\n\n{link}\n\n" +
                "The link works for 24 hours. If you did not ask for this, you can ignore this email; nothing will change.");
        }
        catch (Exception ex)
        {
            HttpContext.RequestServices.GetService<ILogger<AuthController>>()?.LogWarning(ex, "Email-change confirmation could not be sent");
            return false;
        }
        if (!string.IsNullOrEmpty(oldEmail) && !string.Equals(oldEmail, newEmail, StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                await mail.SendAsync(oldEmail, "Your sign-in email is being changed",
                    $"{hello}\n\nSomeone signed in to your Digital Invites account and asked to change its email address to {newEmail}. " +
                    "The change only happens once that address confirms it.\n\nIf this was not you, sign in and change your password now.");
            }
            catch { /* the confirmation itself went out; the heads-up is best-effort */ }
        }
        return true;
    }
}
