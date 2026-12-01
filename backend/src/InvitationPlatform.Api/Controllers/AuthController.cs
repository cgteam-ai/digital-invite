using InvitationPlatform.Api.Auth;
using InvitationPlatform.Api.Dtos;
using InvitationPlatform.Api.Services;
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

    private string AdminToken(AdminAccount a) =>
        jwt.CreateToken(a.Id, a.Email, a.IsSuperAdmin ? "SuperAdmin" : "Admin", a.FullName, passwordHash: a.PasswordHash);

    private string ClientToken(ClientAccount c) =>
        jwt.CreateToken(c.Id, c.Email ?? c.Phone ?? "", "Client", c.FullName, c.InvitationId,
            passwordHash: c.PasswordHash, mustChangePassword: c.MustChangePassword);

    [HttpPost("admin/login")]
    [AllowAnonymous]
    public async Task<IActionResult> AdminLogin([FromBody] LoginRequest req)
    {
        // Emails are compared case-insensitively and trimmed — the same rule the change-email
        // endpoint and the seeder use — so "Admin@x.com " and "admin@x.com" are one account.
        var email = ContactHelper.NormalizeEmail(req.Email) ?? "";
        var admin = await db.AdminAccounts
            .FirstOrDefaultAsync(a => a.Email.ToLower() == email && a.IsActive);

        if (!BCrypt.Net.BCrypt.Verify(req.Password ?? "", admin?.PasswordHash ?? DummyHash) || admin is null)
        {
            // Failed team sign-ins are worth seeing (someone trying the admin panel). The address
            // typed is kept, truncated; the password never is.
            if (Audit is { } audit)
            {
                audit.Add("admin.login_failed", "admin", admin?.Id, details: new { email = email.Length > 256 ? email[..256] : email });
                await db.SaveChangesAsync();
            }
            return Unauthorized(new { error = "Invalid credentials" });
        }

        Audit?.Add("admin.login", "admin", admin.Id, adminId: admin.Id);
        admin.LastLoginAt = DateTime.UtcNow;
        await db.SaveChangesAsync();

        // Super Admins get the elevated role that unlocks the /admin section; every other
        // admin authenticates but stays on the ordinary "Admin" role (no /admin access).
        var role = admin.IsSuperAdmin ? "SuperAdmin" : "Admin";
        return Ok(new LoginResponse(AdminToken(admin), role, admin.FullName, false));
    }

    [HttpPost("client/login")]
    [AllowAnonymous]
    public async Task<IActionResult> ClientLogin([FromBody] LoginRequest req)
    {
        // A single login field accepts either an email or a phone number; we detect which and
        // look up the matching account. (LoginRequest.Email carries whatever the user typed.)
        var identifier = req.Email?.Trim() ?? "";
        ClientAccount? client;
        if (ContactHelper.LooksLikeEmail(identifier))
        {
            var email = ContactHelper.NormalizeEmail(identifier);
            client = await db.ClientAccounts.FirstOrDefaultAsync(c => c.Email == email && c.IsActive);
        }
        else
        {
            var phone = ContactHelper.NormalizePhone(identifier);
            client = phone is null ? null
                : await db.ClientAccounts.FirstOrDefaultAsync(c => c.Phone == phone && c.IsActive);
        }

        if (!BCrypt.Net.BCrypt.Verify(req.Password ?? "", client?.PasswordHash ?? DummyHash) || client is null)
            return Unauthorized(new { error = "Invalid credentials" });

        client.LastLoginAt = DateTime.UtcNow;
        await db.SaveChangesAsync();

        return Ok(new LoginResponse(ClientToken(client), "Client", client.FullName, client.MustChangePassword));
    }

    /// <summary>
    /// Changing the password ends every other session (their tokens carry the old stamp), so the
    /// response carries a fresh token for the caller to keep using.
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
        return Ok(new { ok = true, token = ClientToken(client) });
    }

    [HttpPost("client/change-email")]
    [Authorize(Roles = "Client")]
    public async Task<IActionResult> ChangeClientEmail([FromBody] ChangeEmailRequest req)
    {
        var clientId = Guid.Parse(User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)!.Value);
        var client = await db.ClientAccounts.FindAsync(clientId);
        if (client is null) return Unauthorized();

        if (string.IsNullOrEmpty(req.CurrentPassword) || !BCrypt.Net.BCrypt.Verify(req.CurrentPassword, client.PasswordHash))
            return BadRequest(new { error = "Current password is incorrect" });

        var email = ContactHelper.NormalizeEmail(req.NewEmail);
        if (email is null) return BadRequest(new { error = "New email is required" });
        if (!ContactHelper.IsValidEmail(email) || email.Length > 256)
            return BadRequest(new { error = "Please enter a valid email address" });
        if (await db.ClientAccounts.AnyAsync(c => c.Email == email && c.Id != clientId))
            return BadRequest(new { error = "Email already in use" });

        client.Email = email;
        await db.SaveChangesAsync();
        return Ok(new { ok = true });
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
        return Ok(new { ok = true, token = AdminToken(admin) });
    }

    [HttpPost("admin/change-email")]
    [Authorize(Roles = "Admin,SuperAdmin")]
    public async Task<IActionResult> ChangeAdminEmail([FromBody] ChangeEmailRequest req)
    {
        var adminId = Guid.Parse(User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)!.Value);
        var admin = await db.AdminAccounts.FindAsync(adminId);
        if (admin is null) return Unauthorized();

        if (string.IsNullOrEmpty(req.CurrentPassword) || !BCrypt.Net.BCrypt.Verify(req.CurrentPassword, admin.PasswordHash))
            return BadRequest(new { error = "Current password is incorrect" });

        var email = ContactHelper.NormalizeEmail(req.NewEmail);
        if (email is null) return BadRequest(new { error = "New email is required" });
        if (!ContactHelper.IsValidEmail(email) || email.Length > 256)
            return BadRequest(new { error = "Please enter a valid email address" });
        if (await db.AdminAccounts.AnyAsync(a => a.Email.ToLower() == email && a.Id != adminId))
            return BadRequest(new { error = "Email already in use" });

        Audit?.Add("admin.email_change", "admin", admin.Id, details: new { from = admin.Email, to = email });
        admin.Email = email;
        admin.UpdatedAt = DateTime.UtcNow;
        await db.SaveChangesAsync();
        return Ok(new { ok = true });
    }
}
