namespace InvitationPlatform.Api.Auth;

/// <summary>
/// Names of the rate-limiting policies registered in <c>Program.cs</c>. Constants rather than
/// string literals so an <c>[EnableRateLimiting]</c> attribute cannot drift from the
/// registration — a typo there is accepted silently at startup and shows up only as an endpoint
/// that was never actually limited.
///
/// Every policy is partitioned per client IP (see the forwarded-headers setup in Program.cs).
/// </summary>
public static class RateLimitPolicies
{
    /// <summary>
    /// The anonymous "find my table" lookup. Limited because the seating token is a capability
    /// that ends up printed on a card at the venue: once it leaks, the only thing between a
    /// stranger and the whole guest list is how fast they can query.
    ///
    /// Sized for the real usage pattern, which is bursty — a hundred guests arriving at once,
    /// each searching once or twice from their own phone — so the budget is per IP and
    /// comfortably above what one guest needs, while far below a useful scrape rate.
    /// </summary>
    public const string SeatingLookup = "seating-lookup";

    /// <summary>
    /// Logins and password changes. A person mistypes a password a few times; a guessing
    /// script needs thousands. 10 attempts per 5 minutes per IP stops the second without
    /// bothering the first.
    /// </summary>
    public const string Auth = "auth";

    /// <summary>
    /// Anonymous writes that cost us something per call: RSVP submissions (rows in the couple's
    /// dashboard) — 20 a minute per IP, enough for a family sharing one Wi-Fi.
    /// </summary>
    public const string PublicWrite = "public-write";

    /// <summary>
    /// The landing page "Request a demo" form, which sends an email per call. 5 per 10 minutes.
    /// </summary>
    public const string DemoRequest = "demo-request";

    /// <summary>
    /// Personal guest-link resolution. Guest links are name-based, so this is what stands between
    /// a stranger and trying every common name: 60 a minute per IP is far beyond what one person
    /// opening invitations needs, and far below a useful guessing rate.
    /// </summary>
    public const string GuestLookup = "guest-lookup";
}
