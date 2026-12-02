using System.Security.Claims;
using System.Text.Json.Nodes;
using InvitationPlatform.Api.Auth;
using InvitationPlatform.Api.Controllers;
using InvitationPlatform.Api.Dtos;
using InvitationPlatform.Api.Services.Email;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;

namespace InvitationPlatform.Tests;

public class SessionCookieTests
{
    private static AuthController WithHttp(AuthController c)
    {
        c.ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() };
        c.HttpContext.Request.Scheme = "https";
        c.HttpContext.Request.Host = new HostString("digital-invite.net");
        return c;
    }

    [Fact]
    public async Task Browser_sign_in_sets_an_HttpOnly_cookie_and_returns_no_token()
    {
        using var db = TestSupport.NewDb();
        TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        var auth = WithHttp(TestSupport.NewAuthController(db));

        var body = TestSupport.Body<LoginResponse>(await auth.AdminLogin(new LoginRequest("boss@example.com", "Str0ngPass!")));

        Assert.Null(body.Token);
        Assert.Equal("SuperAdmin", body.Role);
        var cookie = auth.HttpContext.Response.Headers.SetCookie.ToString();
        Assert.StartsWith(AuthCookies.Admin + "=", cookie);
        Assert.Contains("httponly", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("secure", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("samesite=strict", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("path=/api", cookie, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Api_clients_can_still_ask_for_the_token()
    {
        using var db = TestSupport.NewDb();
        TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        var auth = WithHttp(TestSupport.NewAuthController(db));
        auth.HttpContext.Request.Headers[AuthCookies.BearerModeHeader] = "bearer";

        var body = TestSupport.Body<LoginResponse>(await auth.AdminLogin(new LoginRequest("boss@example.com", "Str0ngPass!")));
        Assert.False(string.IsNullOrEmpty(body.Token));
    }

    [Fact]
    public void Each_area_reads_its_own_cookie()
    {
        Assert.Equal(AuthCookies.Admin, AuthCookies.ForPath("/api/admin/invitations"));
        Assert.Equal(AuthCookies.Admin, AuthCookies.ForPath("/api/auth/admin/change-password"));
        Assert.Equal(AuthCookies.Client, AuthCookies.ForPath("/api/client/guests"));
        Assert.Equal(AuthCookies.Client, AuthCookies.ForPath("/api/auth/client/change-email"));
        Assert.Null(AuthCookies.ForPath("/api/public/invitations/x"));
    }

    [Fact]
    public async Task Logout_clears_the_cookie()
    {
        using var db = TestSupport.NewDb();
        var auth = WithHttp(TestSupport.NewAuthController(db));
        auth.ClientLogout();
        var cookie = auth.HttpContext.Response.Headers.SetCookie.ToString();
        Assert.StartsWith(AuthCookies.Client + "=;", cookie);
        Assert.Contains("expires=Thu, 01 Jan 1970", cookie, StringComparison.OrdinalIgnoreCase);
    }
}

public class EmailChangeTests
{
    private sealed class RecordingSender(bool configured = true) : IEmailSender
    {
        public bool IsConfigured { get; } = configured;
        public List<(string To, string Subject, string Body)> Sent { get; } = [];
        public Task SendAsync(string to, string subject, string body, string? replyTo = null, CancellationToken ct = default)
        { Sent.Add((to, subject, body)); return Task.CompletedTask; }
    }

    private static readonly IConfiguration Config = new ConfigurationBuilder()
        .AddInMemoryCollection(new Dictionary<string, string?> { ["App:PublicBaseUrl"] = "https://digital-invite.net" }).Build();

    private static AuthController SignedInClient(Infrastructure.Data.AppDbContext db, Guid clientId)
    {
        var auth = TestSupport.NewAuthController(db);
        auth.ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext
        { User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, clientId.ToString()), new Claim(ClaimTypes.Role, "Client")], "t")) } };
        return auth;
    }

    private static async Task<(Domain.Entities.ClientAccount client, Domain.Entities.Invitation inv)> SeedClientAsync(Infrastructure.Data.AppDbContext db)
    {
        var inv = TestSupport.SeedInvitation(db);
        var admin = TestSupport.SeedAdmin(db, $"boss{Guid.NewGuid():N}@example.com", "Str0ngPass!", isSuperAdmin: true);
        await TestSupport.NewAdminController(db, admin.Id).CreateClient(new CreateClientRequest(inv.Id, "old@example.com", "Couple!Pass1", "Couple", null));
        return (await db.ClientAccounts.SingleAsync(), inv);
    }

    private static string TokenFrom(string body) => body[(body.IndexOf("/confirm-email#", StringComparison.Ordinal) + 15)..].Split('\n')[0].Trim();

    [Fact]
    public async Task The_new_address_must_confirm_before_the_change_applies()
    {
        using var db = TestSupport.NewDb();
        var (client, _) = await SeedClientAsync(db);
        var mail = new RecordingSender();

        var r = await SignedInClient(db, client.Id).ChangeClientEmail(new ChangeEmailRequest("Couple!Pass1", "New@Example.com"), mail, Config);
        Assert.IsType<OkObjectResult>(r);
        Assert.Equal("old@example.com", (await db.ClientAccounts.SingleAsync()).Email);   // not yet

        var toNew = Assert.Single(mail.Sent, m => m.To == "new@example.com");
        Assert.Contains("https://digital-invite.net/confirm-email#", toNew.Body);
        Assert.Contains(mail.Sent, m => m.To == "old@example.com");                    // heads-up to the old inbox
        Assert.DoesNotContain(TokenFrom(toNew.Body), (await db.ClientAccounts.SingleAsync()).EmailChangeTokenHash);   // only a hash is stored

        var confirm = await TestSupport.NewAuthController(db).ConfirmEmail(new ConfirmEmailRequest(TokenFrom(toNew.Body)));
        Assert.IsType<OkObjectResult>(confirm);
        var after = await db.ClientAccounts.SingleAsync();
        Assert.Equal("new@example.com", after.Email);
        Assert.Null(after.PendingEmail);
        Assert.Null(after.EmailChangeTokenHash);

        // A link works once.
        Assert.IsType<BadRequestObjectResult>(await TestSupport.NewAuthController(db).ConfirmEmail(new ConfirmEmailRequest(TokenFrom(toNew.Body))));
    }

    [Fact]
    public async Task An_expired_link_changes_nothing()
    {
        using var db = TestSupport.NewDb();
        var (client, _) = await SeedClientAsync(db);
        var mail = new RecordingSender();
        await SignedInClient(db, client.Id).ChangeClientEmail(new ChangeEmailRequest("Couple!Pass1", "new@example.com"), mail, Config);
        var c = await db.ClientAccounts.SingleAsync();
        c.EmailChangeExpiresAt = DateTime.UtcNow.AddMinutes(-1);
        db.SaveChanges();

        var r = await TestSupport.NewAuthController(db).ConfirmEmail(new ConfirmEmailRequest(TokenFrom(mail.Sent[0].Body)));
        Assert.Contains("expired", JsonNode.Parse(System.Text.Json.JsonSerializer.Serialize(((ObjectResult)r).Value))!["error"]!.GetValue<string>());
        Assert.Equal("old@example.com", (await db.ClientAccounts.SingleAsync()).Email);
    }

    [Fact]
    public async Task Wrong_password_bad_address_or_no_email_service_are_refused()
    {
        using var db = TestSupport.NewDb();
        var (client, _) = await SeedClientAsync(db);
        var auth = SignedInClient(db, client.Id);
        Assert.IsType<BadRequestObjectResult>(await auth.ChangeClientEmail(new ChangeEmailRequest("wrong", "new@example.com"), new RecordingSender(), Config));
        Assert.IsType<BadRequestObjectResult>(await auth.ChangeClientEmail(new ChangeEmailRequest("Couple!Pass1", "not-an-email"), new RecordingSender(), Config));
        var off = new RecordingSender(configured: false);
        Assert.IsType<BadRequestObjectResult>(await auth.ChangeClientEmail(new ChangeEmailRequest("Couple!Pass1", "new@example.com"), off, Config));
        Assert.Empty(off.Sent);
        Assert.Null((await db.ClientAccounts.SingleAsync()).PendingEmail);
    }

    [Fact]
    public async Task Admin_email_change_is_confirmed_the_same_way_and_logged()
    {
        using var db = TestSupport.NewDb();
        var admin = TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        var auth = TestSupport.NewAuthController(db);
        auth.ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext
        { User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, admin.Id.ToString()), new Claim(ClaimTypes.Role, "SuperAdmin")], "t")) } };
        var mail = new RecordingSender();

        Assert.IsType<OkObjectResult>(await auth.ChangeAdminEmail(new ChangeEmailRequest("Str0ngPass!", "boss2@example.com"), mail, Config));
        Assert.Equal("boss@example.com", (await db.AdminAccounts.SingleAsync()).Email);
        var token = TokenFrom(mail.Sent.Single(m => m.To == "boss2@example.com").Body);
        Assert.IsType<OkObjectResult>(await TestSupport.NewAuthController(db).ConfirmEmail(new ConfirmEmailRequest(token)));
        Assert.Equal("boss2@example.com", (await db.AdminAccounts.SingleAsync()).Email);
    }

    [Fact]
    public async Task A_planner_changing_the_couples_email_still_applies_at_once()
    {
        using var db = TestSupport.NewDb();
        var (client, _) = await SeedClientAsync(db);
        var admin = await db.AdminAccounts.FirstAsync();
        await TestSupport.NewAdminController(db, admin.Id).UpdateClientCredentials(client.Id, new UpdateClientCredentialsRequest("planner-set@example.com", null));
        Assert.Equal("planner-set@example.com", (await db.ClientAccounts.SingleAsync()).Email);
    }
}
