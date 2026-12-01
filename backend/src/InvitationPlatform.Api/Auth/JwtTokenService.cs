using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.IdentityModel.Tokens;

namespace InvitationPlatform.Api.Auth;

public class JwtSettings
{
    public required string Key { get; init; }
    public string Issuer { get; init; } = "InvitationPlatform";
    public string Audience { get; init; } = "InvitationPlatform";
    public int ExpiryMinutes { get; init; } = 60;
}

public class JwtTokenService(JwtSettings settings)
{
    /// <summary>Lifetime of an issued token, which the session cookie matches.</summary>
    public int ExpiryMinutes => settings.ExpiryMinutes;

    /// <summary>Claim carrying <see cref="SecurityStamp"/>; see <see cref="SessionValidator"/>.</summary>
    public const string StampClaim = "stamp";

    /// <summary>Present (value "true") on a client token issued while a password change is pending.</summary>
    public const string MustChangePasswordClaim = "must_change_password";

    /// <summary>
    /// A short fingerprint of the account's current password hash. Every token carries the stamp
    /// of the hash it was issued against, and every request re-checks it, so changing or resetting
    /// a password ends every session issued before — without a migration or a revocation table.
    /// Hashing the hash means the token reveals nothing usable about it.
    /// </summary>
    public static string SecurityStamp(string passwordHash) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(passwordHash)))[..16];

    public string CreateToken(Guid userId, string email, string role, string? fullName,
        Guid? invitationId = null, string? passwordHash = null, bool mustChangePassword = false)
    {
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, userId.ToString()),
            new(ClaimTypes.Email, email),
            new(ClaimTypes.Role, role),
            new("name", fullName ?? "")
        };
        if (invitationId.HasValue)
            claims.Add(new("invitation_id", invitationId.Value.ToString()));
        if (passwordHash is not null)
            claims.Add(new(StampClaim, SecurityStamp(passwordHash)));
        if (mustChangePassword)
            claims.Add(new(MustChangePasswordClaim, "true"));

        var creds = new SigningCredentials(
            new SymmetricSecurityKey(Encoding.UTF8.GetBytes(settings.Key)),
            SecurityAlgorithms.HmacSha256);

        var token = new JwtSecurityToken(
            issuer: settings.Issuer,
            audience: settings.Audience,
            claims: claims,
            expires: DateTime.UtcNow.AddMinutes(settings.ExpiryMinutes),
            signingCredentials: creds);

        return new JwtSecurityTokenHandler().WriteToken(token);
    }
}
