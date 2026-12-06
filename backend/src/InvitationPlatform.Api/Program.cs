using Scalar.AspNetCore;
using System.Security.Cryptography;
using System.Text;
using System.Threading.RateLimiting;
using InvitationPlatform.Api.Auth;
using InvitationPlatform.Api.Services;
using InvitationPlatform.Api.Services.Email;
using InvitationPlatform.Api.Services.Media;
using InvitationPlatform.Api.Services.Seeding;
using InvitationPlatform.Api.Services.Storage;
using InvitationPlatform.Domain.Entities;
using InvitationPlatform.Infrastructure.Data;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Rewrite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;
using Microsoft.IdentityModel.Tokens;
using Npgsql;

var builder = WebApplication.CreateBuilder(args);

// ── JWT key — loaded from DB, generated once on first boot ────────────
var connectionString = builder.Configuration.GetConnectionString("DefaultConnection")
    ?? throw new InvalidOperationException("DefaultConnection is not configured.");

// Opens the first connection, retrying while the database refuses it. This runs before the
// host is built, so an unhandled failure here kills the process outright — which is exactly
// what happens in Docker, where containers start in parallel, and against a serverless
// database that has auto-suspended and needs a moment to wake.
static async Task<NpgsqlConnection> OpenWithRetryAsync(string connectionString, int attempts = 10)
{
    for (var attempt = 1; ; attempt++)
    {
        var conn = new NpgsqlConnection(connectionString);
        try
        {
            await conn.OpenAsync();
            return conn;
        }
        catch (Exception ex) when (attempt < attempts)
        {
            await conn.DisposeAsync();
            var delay = TimeSpan.FromSeconds(Math.Min(attempt * 2, 10));
            Console.WriteLine(
                $"WARN  Database not reachable (attempt {attempt}/{attempts}): {ex.Message} " +
                $"Retrying in {delay.TotalSeconds:0}s.");
            await Task.Delay(delay);
        }
    }
}

string jwtKey;
{
    await using var conn = await OpenWithRetryAsync(connectionString);

    await using var setup = conn.CreateCommand();
    setup.CommandText = """
        CREATE TABLE IF NOT EXISTS system_settings (
            key         VARCHAR(100) PRIMARY KEY,
            value       TEXT        NOT NULL,
            updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        """;
    await setup.ExecuteNonQueryAsync();

    await using var sel = conn.CreateCommand();
    sel.CommandText = "SELECT value FROM system_settings WHERE key = 'jwt_signing_key'";
    var existing = await sel.ExecuteScalarAsync() as string;

    if (existing is not null)
    {
        jwtKey = existing;
    }
    else
    {
        jwtKey = Convert.ToBase64String(RandomNumberGenerator.GetBytes(64));
        await using var ins = conn.CreateCommand();
        ins.CommandText = "INSERT INTO system_settings (key, value) VALUES ('jwt_signing_key', @v)";
        ins.Parameters.AddWithValue("v", jwtKey);
        await ins.ExecuteNonQueryAsync();
        Console.WriteLine("INFO  Generated and persisted new JWT signing key.");
    }
}

// ── Database ──────────────────────────────────────────────────────────
builder.Services.AddDbContext<AppDbContext>(o =>
    o.UseNpgsql(
        connectionString,
        npg =>
        {
            npg.MigrationsAssembly("InvitationPlatform.Infrastructure");
            // Retry transient failures instead of returning a 500. Pooled connections die
            // whenever the database restarts — which happens on every deployment that
            // recreates the db container, and whenever a serverless database auto-suspends.
            // Safe here because nothing in the codebase opens an explicit transaction; those
            // would have to be wrapped in the execution strategy by hand.
            npg.EnableRetryOnFailure(maxRetryCount: 5, maxRetryDelay: TimeSpan.FromSeconds(5),
                                     errorCodesToAdd: null);
        }));

// ── Auth ─────────────────────────────────────────────────────────────
var jwtSettings = new JwtSettings
{
    Key           = jwtKey,
    Issuer        = builder.Configuration["Jwt:Issuer"]        ?? "InvitationPlatform",
    Audience      = builder.Configuration["Jwt:Audience"]      ?? "InvitationPlatform",
    ExpiryMinutes = int.TryParse(builder.Configuration["Jwt:ExpiryMinutes"], out var em) ? em : 60
};
builder.Services.AddSingleton(jwtSettings);
builder.Services.AddSingleton<JwtTokenService>();

builder.Services
    .AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(opt =>
    {
        opt.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = true,
            ValidateAudience = true,
            ValidateLifetime = true,
            ValidateIssuerSigningKey = true,
            ValidIssuer    = jwtSettings.Issuer,
            ValidAudience  = jwtSettings.Audience,
            IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(jwtKey)),
            ClockSkew = TimeSpan.FromSeconds(30)
        };
        // A valid signature only proves we issued the token. Re-check the account so that
        // deactivation and password changes/resets end existing sessions immediately.
        opt.Events = new JwtBearerEvents
        {
            // Browsers sign in with an HttpOnly cookie (see AuthCookies); API clients keep using
            // the Authorization header, which wins when both are present.
            OnMessageReceived = ctx =>
            {
                if (!string.IsNullOrEmpty(ctx.Request.Headers.Authorization)) return Task.CompletedTask;
                var name = AuthCookies.ForPath(ctx.Request.Path);
                if (name is not null && ctx.Request.Cookies.TryGetValue(name, out var token) && !string.IsNullOrEmpty(token))
                {
                    ctx.Token = token;
                    ctx.HttpContext.Items[AuthCookies.ViaCookieItem] = true;
                }
                return Task.CompletedTask;
            },
            OnTokenValidated = async ctx =>
            {
                var db = ctx.HttpContext.RequestServices.GetRequiredService<AppDbContext>();
                var reason = await SessionValidator.ValidateAsync(ctx.Principal!, db, ctx.HttpContext.RequestAborted);
                if (reason is not null) ctx.Fail(reason);
            }
        };
    });
builder.Services.AddAuthorization();

// ── MVC + OpenAPI ────────────────────────────────────────────────────
builder.Services.AddControllers().AddJsonOptions(o =>
{
    o.JsonSerializerOptions.PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase;
    o.JsonSerializerOptions.DefaultIgnoreCondition =
        System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull;
});
builder.Services.AddOpenApi();

// ── Media storage ────────────────────────────────────────────────────
builder.Services.Configure<StorageOptions>(builder.Configuration.GetSection("Storage"));
builder.Services.Configure<MediaOptions>(builder.Configuration.GetSection("Media"));
builder.Services.AddSingleton<IFileStorage, LocalFileStorage>();
builder.Services.AddScoped<MediaService>();

// ── Email (landing-page demo requests) ───────────────────────────────
builder.Services.Configure<SmtpOptions>(builder.Configuration.GetSection("Smtp"));
builder.Services.AddHttpClient();                 // used to fetch OAuth2 tokens
builder.Services.AddSingleton<IEmailSender, SmtpEmailSender>();

// ── Seeding (Super Admin credentials from config via the Options pattern) ─────
builder.Services.Configure<SuperAdminSettings>(builder.Configuration.GetSection("SuperAdmin"));
builder.Services.AddScoped<DatabaseSeeder>();

// ── Client IP behind the proxies ─────────────────────────────────────
// Required by the seating rate limiter below, which partitions per caller. In production the
// chain is  client → Caddy → nginx → api, so the API's immediate peer is always the web
// container: without this every request shares one partition and the first scraper locks every
// guest at the venue out of the lookup. Caddy replaces X-Forwarded-For with the connecting
// address and discards whatever the client sent (its default, since no peer is in
// trusted_proxies), then nginx appends its own peer — so the header arrives as "<client>, <caddy>"
// and ForwardLimit = 2 walks back exactly those two hops. Both entries were written by our own
// proxies, which is what makes the result trustworthy. The api container publishes no port and is
// reachable only on the private compose network, so the proxy lists stay empty rather than
// pinning Docker's dynamically-assigned subnet.
builder.Services.Configure<ForwardedHeadersOptions>(o =>
{
    o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    o.ForwardLimit = 2;
    o.KnownIPNetworks.Clear();
    o.KnownProxies.Clear();
});

// ── Rate limiting ────────────────────────────────────────────────────
// Per-endpoint policies only (see RateLimitPolicies for each budget and why). A global limiter
// is the wrong shape: one invitation page pulls dozens of images from /api/public/media, so a
// budget large enough for that would be useless against someone guessing passwords.
builder.Services.AddSingleton<GuestLinkGuard>();
builder.Services.AddSingleton<LoginGuard>();

// ── Team activity log + retention of personal data (privacy policy, section 6) ──
builder.Services.AddHttpContextAccessor();
builder.Services.AddScoped<AuditLogger>();
builder.Services.Configure<RetentionOptions>(builder.Configuration.GetSection("Retention"));
builder.Services.AddHostedService<RetentionService>();
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;

    static void PerIp(RateLimiterOptions o, string policy, int permits, TimeSpan window) =>
        o.AddPolicy(policy, http => RateLimitPartition.GetFixedWindowLimiter(
            http.Connection.RemoteIpAddress?.ToString() ?? "unknown",
            _ => new FixedWindowRateLimiterOptions { PermitLimit = permits, Window = window, QueueLimit = 0 }));

    // Find-my-table at the venue. Many guests arrive at once through ONE address (the venue
    // Wi-Fi, or a carrier's shared mobile address) and each makes ~4 requests, so a flat 30 a
    // minute turned guests away. A token bucket per address: a burst of 120 for the arrival rush,
    // refilled at 120 a minute — about 30 guests a minute through a single address, sustained.
    // Scraping is still slowed to the same rate, and the couple can revoke a leaked link.
    o.AddPolicy(RateLimitPolicies.SeatingLookup, http => RateLimitPartition.GetTokenBucketLimiter(
        http.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new TokenBucketRateLimiterOptions
        {
            TokenLimit = 120,
            TokensPerPeriod = 30,
            ReplenishmentPeriod = TimeSpan.FromSeconds(15),
            QueueLimit = 0,
            AutoReplenishment = true
        }));
    // A flood ceiling only: wrong passwords are counted per account by LoginGuard, which never
    // counts a correct one, so this can be roomy enough for a shared carrier or office address.
    PerIp(o, RateLimitPolicies.Auth, 30, TimeSpan.FromMinutes(5));
    // RSVPs. Guests on the same mobile carrier share one address (carrier-grade NAT is the norm
    // here), and most of a wedding replies in the minutes after the couple shares the link. The
    // flat 20 a minute turned real guests away under load testing, so: a token bucket per address,
    // a burst of 100 for that rush, refilled at 60 a minute. Spam is still slowed to one reply a
    // second per address; the e2e suite checks both sides.
    o.AddPolicy(RateLimitPolicies.PublicWrite, http => RateLimitPartition.GetTokenBucketLimiter(
        http.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new TokenBucketRateLimiterOptions
        {
            TokenLimit = 100,
            TokensPerPeriod = 15,
            ReplenishmentPeriod = TimeSpan.FromSeconds(15),
            QueueLimit = 0,
            AutoReplenishment = true
        }));
    PerIp(o, RateLimitPolicies.DemoRequest, 5, TimeSpan.FromMinutes(10));

    o.OnRejected = async (ctx, ct) =>
    {
        var retryAfter = ctx.Lease.TryGetMetadata(MetadataName.RetryAfter, out var ra)
            ? (int)Math.Ceiling(ra.TotalSeconds) : 60;
        ctx.HttpContext.Response.Headers.RetryAfter = retryAfter.ToString();
        ctx.HttpContext.RequestServices.GetRequiredService<ILoggerFactory>()
            .CreateLogger("RateLimiter")
            .LogWarning("Rate limit hit on {Path} by {Ip}",
                ctx.HttpContext.Request.Path,
                ctx.HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown");
        await ctx.HttpContext.Response.WriteAsJsonAsync(
            new { error = "Too many attempts. Please wait a few minutes and try again." }, ct);
    };
});

// ── CORS ─────────────────────────────────────────────────────────────
// In every supported setup the pages and the API share an origin — nginx proxies /api/* in
// the container stack, and the API serves the pages itself under "dotnet run" — so production
// needs no cross-origin grant at all, and gets none. Same-origin requests are unaffected by
// an empty policy; only a genuinely cross-origin caller would be refused.
//
// Cors:AllowedOrigins exists for the one case that would need it: hosting the frontend on a
// separate domain. Development keeps the old allow-anything behaviour so a page opened from
// a different dev server still works.
var corsOrigins = builder.Configuration.GetSection("Cors:AllowedOrigins").Get<string[]>() ?? [];
builder.Services.AddCors(o => o.AddPolicy("Frontend", p =>
{
    if (corsOrigins.Length > 0)
        p.WithOrigins(corsOrigins).AllowAnyHeader().AllowAnyMethod();
    else if (builder.Environment.IsDevelopment())
        p.SetIsOriginAllowed(_ => true).AllowAnyHeader().AllowAnyMethod();
}));

var app = builder.Build();

// ── Auto-migrate + seed initial admin on startup ─────────────────────
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
    await db.Database.MigrateAsync();

    // All idempotent seeding (Super Admin from config, built-in templates, guest-slug backfill)
    // lives in DatabaseSeeder — see Services/Seeding.
    await scope.ServiceProvider.GetRequiredService<DatabaseSeeder>().SeedAsync();
}

// Must be the FIRST middleware: everything downstream that reads the caller's address — the
// seating rate limiter's partition key above all — sees whatever this leaves behind.
app.UseForwardedHeaders();

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi();
    app.MapScalarApiReference();   // UI at /scalar/v1

    // Walk up 3 directories (Api → src → backend → repo root) to serve the HTML files.
    // Allows opening http://localhost:5000/admin.html without any extra config.
    var repoRoot = builder.Environment.ContentRootPath;
    for (var i = 0; i < 3; i++) repoRoot = Path.GetDirectoryName(repoRoot) ?? repoRoot;

    var frontendDir = Path.Combine(repoRoot, "frontend");
    if (File.Exists(Path.Combine(frontendDir, "index.html")))
    {
        app.UseRewriter(new RewriteOptions()
            // Personal guest links: /invite/<name-slug> → the dispatcher, which reads the slug.
            .AddRewrite(@"^invite/[A-Za-z0-9._~-]+$", "invitation.html", skipRemainingRules: true)
            // Find-my-table links: /seating/<token> → the lookup page, which reads the token from
            // the path. Base64url, so the character class allows - and _ as well.
            .AddRewrite(@"^seating/[A-Za-z0-9._~-]+$", "seating.html", skipRemainingRules: true)
            // Template folder without a file: /templates/wedding/elegant-noir → its index.html.
            .AddRewrite(@"^(templates/[A-Za-z0-9-]+/[A-Za-z0-9-]+)/?$", "$1/index.html", skipRemainingRules: true)
            // Any extensionless single-segment page path → its .html file
            // (e.g. /admin → /admin.html). "health" is excluded because it's a mapped endpoint.
            .AddRewrite(@"^(?!health$)([A-Za-z0-9-]+)$", "$1.html", skipRemainingRules: true));

        // Serve the landing page at "/" (and index.html inside any template folder), matching
        // what the nginx web container does in the container stack. Must run before UseStaticFiles.
        app.UseDefaultFiles(new DefaultFilesOptions
        {
            FileProvider = new PhysicalFileProvider(frontendDir),
            RequestPath  = ""
        });

        app.UseStaticFiles(new StaticFileOptions
        {
            FileProvider = new PhysicalFileProvider(frontendDir),
            RequestPath  = "",
            // HTML and config must always revalidate so a fresh deploy is never masked by a
            // stale cached page (the old "works only after Ctrl+F5" symptom).
            OnPrepareResponse = ctx =>
            {
                var path = ctx.File.Name;
                if (path.EndsWith(".html", StringComparison.OrdinalIgnoreCase) ||
                    path.Equals("config.js", StringComparison.OrdinalIgnoreCase) ||
                    // the demo invitations behind the landing page Preview links
                    path.Equals("demo-data.js", StringComparison.OrdinalIgnoreCase))
                {
                    ctx.Context.Response.Headers.CacheControl = "no-cache, no-store, must-revalidate";
                    ctx.Context.Response.Headers.Pragma = "no-cache";
                    ctx.Context.Response.Headers.Expires = "0";
                }
            }
        });
        app.Logger.LogInformation("Serving HTML files from {Root}", frontendDir);
    }
}

app.UseCors("Frontend");
// After routing (implicit in minimal hosting), so the per-endpoint [EnableRateLimiting] policy
// on PublicSeatingController is visible to it.
app.UseRateLimiter();
app.UseAuthentication();
// Cross-site request forgery: a write authenticated by the cookie must carry the X-CSRF header,
// which only this origin's own pages can send (see AuthCookies).
app.Use(async (ctx, next) =>
{
    if (ctx.Items.ContainsKey(AuthCookies.ViaCookieItem)
        && !HttpMethods.IsGet(ctx.Request.Method) && !HttpMethods.IsHead(ctx.Request.Method)
        && !HttpMethods.IsOptions(ctx.Request.Method)
        && ctx.Request.Headers[AuthCookies.CsrfHeader] != "1")
    {
        ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
        await ctx.Response.WriteAsJsonAsync(new { error = "Missing request header. Please reload the page." });
        return;
    }
    await next();
});
// A client whose password was set by an admin must replace it before doing anything else. The
// dashboard already enforces this; this makes the API enforce it too, so a token issued with a
// pending change cannot be used directly against the client endpoints.
app.Use(async (ctx, next) =>
{
    if (ctx.User.HasClaim(JwtTokenService.MustChangePasswordClaim, "true")
        && ctx.Request.Path.StartsWithSegments("/api/client"))
    {
        ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
        await ctx.Response.WriteAsJsonAsync(new { error = "Please change your password first." });
        return;
    }
    await next();
});
app.UseAuthorization();
app.MapControllers();

app.MapGet("/health", () => Results.Ok(new { status = "ok", time = DateTime.UtcNow }));

app.Run();
