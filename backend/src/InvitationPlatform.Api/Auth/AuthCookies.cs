namespace InvitationPlatform.Api.Auth;

/// <summary>
/// Sign-in sessions for the browser, carried in HttpOnly cookies rather than in page storage.
/// A script running on the page — including an injected one — cannot read an HttpOnly cookie, so
/// it can no longer walk off with a planner's or couple's session.
///
/// Two cookies, so a planner and a couple can be signed in in the same browser without one
/// replacing the other. Both are scoped to /api, SameSite=Strict and Secure (browsers accept
/// Secure cookies on http://localhost, so local development and the test stacks still work).
///
/// Cookie-authenticated writes must also carry <see cref="CsrfHeader"/>: only a page on this
/// origin can add a custom header without a CORS preflight, and the API grants no cross-origin
/// access, so another site cannot make a signed-in browser change anything.
///
/// API clients (tools, tests) can still use "Authorization: Bearer"; they ask for the token in
/// the sign-in response with <see cref="BearerModeHeader"/>.
/// </summary>
public static class AuthCookies
{
    public const string Admin = "di_admin";
    public const string Client = "di_client";
    public const string CsrfHeader = "X-CSRF";
    public const string BearerModeHeader = "X-Auth-Mode";
    public const string ViaCookieItem = "auth-via-cookie";

    /// <summary>The cookie that authenticates requests to this path, or null for none.</summary>
    public static string? ForPath(PathString path) =>
        path.StartsWithSegments("/api/admin") || path.StartsWithSegments("/api/auth/admin") ? Admin
        : path.StartsWithSegments("/api/client") || path.StartsWithSegments("/api/auth/client") ? Client
        : null;

    private static CookieOptions Options(DateTimeOffset? expires) => new()
    {
        HttpOnly = true,
        Secure = true,
        SameSite = SameSiteMode.Strict,
        Path = "/api",
        Expires = expires,
        IsEssential = true
    };

    public static void Set(HttpResponse response, string name, string token, int expiryMinutes) =>
        response.Cookies.Append(name, token, Options(DateTimeOffset.UtcNow.AddMinutes(expiryMinutes)));

    public static void Clear(HttpResponse response, string name) =>
        response.Cookies.Delete(name, Options(null));

    /// <summary>True when the caller asked for the token in the response body (API clients).</summary>
    public static bool WantsBearer(HttpContext? http) =>
        http is null || string.Equals(http.Request.Headers[BearerModeHeader], "bearer", StringComparison.OrdinalIgnoreCase);
}
