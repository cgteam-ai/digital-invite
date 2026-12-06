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
    /// Sized for the real usage pattern, which is bursty — a hundred guests arriving at once, often
    /// through the venue's single Wi-Fi address — so it is a token bucket (burst 120, 120 a minute)
    /// rather than a flat per-minute count. See Program.cs.
    /// </summary>
    public const string SeatingLookup = "seating-lookup";

    /// <summary>
    /// Sign-ins and password changes: a flood ceiling of 30 requests per 5 minutes per IP. Password
    /// guessing itself is stopped by <see cref="LoginGuard"/>, which counts wrong passwords per
    /// account and never counts a correct one, so real people sharing an address are not refused.
    /// Sign-out is exempt.
    /// </summary>
    public const string Auth = "auth";

    /// <summary>
    /// Anonymous writes that cost us something per call: RSVP submissions (rows in the couple's
    /// dashboard). A token bucket per IP (burst 100, 60 a minute): guests on one carrier share an
    /// address, and a wedding replies in a rush right after the link is shared. See Program.cs.
    /// </summary>
    public const string PublicWrite = "public-write";

    /// <summary>
    /// The landing page "Request a demo" form, which sends an email per call. 5 per 10 minutes.
    /// </summary>
    public const string DemoRequest = "demo-request";
}
