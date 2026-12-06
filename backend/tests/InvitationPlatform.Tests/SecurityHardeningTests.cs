using System.IdentityModel.Tokens.Jwt;
using System.IO.Compression;
using System.Security.Claims;
using System.Text.Json.Nodes;
using InvitationPlatform.Api.Auth;
using InvitationPlatform.Api.Controllers;
using InvitationPlatform.Api.Dtos;
using InvitationPlatform.Api.Services;
using InvitationPlatform.Api.Services.Media;
using InvitationPlatform.Api.Services.Seeding;
using InvitationPlatform.Domain.Entities;
using InvitationPlatform.Domain.Enums;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;

namespace InvitationPlatform.Tests;

/// <summary>Regression tests for the code-review security fixes, one region per finding.</summary>
public class SecurityHardeningTests
{
    // ── Script URLs in invitation content ─────────────────────

    [Theory]
    [InlineData("javascript:alert(1)")]
    [InlineData("  JaVaScRiPt:alert(1)")]
    [InlineData("java\tscript:alert(1)")]          // browsers strip tabs/newlines inside URLs
    [InlineData("java\nscript:alert(1)")]
    [InlineData("\u0001javascript:alert(1)")]
    [InlineData("vbscript:msgbox(1)")]
    [InlineData("data:text/html,<script>alert(1)</script>")]
    [InlineData("data:image/svg+xml,<svg onload=alert(1)>")]
    public void Dangerous_urls_are_detected(string url) => Assert.True(UrlSafety.IsDangerous(url));

    [Theory]
    [InlineData("https://maps.google.com/?q=x")]
    [InlineData("http://example.com")]
    [InlineData("/api/public/media/123")]
    [InlineData("../../assets/photo.jpg")]
    [InlineData("mailto:a@b.c")]
    [InlineData("tel:+96171000000")]
    [InlineData("Main Street 12, Beirut")]          // plain address — templates turn it into a map search
    [InlineData("data:image/png;base64,iVBOR")]
    [InlineData("Our love story began with javascript: and coffee")]
    [InlineData(null)]
    [InlineData("")]
    public void Ordinary_values_are_kept(string? value) => Assert.False(UrlSafety.IsDangerous(value));

    [Fact]
    public void Saving_blanks_script_urls_everywhere_in_the_content()
    {
        var inv = new Invitation { Slug = "x", Title = "x", PublicToken = "t" };
        InvitationDataMapper.ApplyData(inv, new InvitationData
        {
            Locations = new LocationsData { Items = [new LocationItem { Name = "Venue", Url = "javascript:alert(1)" }] },
            Memories = new MemoriesData { Url = "java\tscript:alert(2)", ButtonText = "Share" },
            Rsvp = new RsvpData { ContactLink = "javascript:alert(3)", MaxPeople = 4 },
            Timeline = new TimelineData { Items = [new TimelineItem { Title = "Dinner", Url = "vbscript:x" }] }
        });

        var json = System.Text.Json.JsonSerializer.Serialize(InvitationDataMapper.ToData(inv));
        Assert.DoesNotContain("script:", json, StringComparison.OrdinalIgnoreCase);
        var data = InvitationDataMapper.ToData(inv);
        Assert.Equal("Venue", data.Locations!.Items[0].Name);         // the rest is untouched
        Assert.Equal("Share", data.Memories!.ButtonText);
        Assert.Equal(4, inv.MaxAttendees);
    }

    [Fact]
    public void Script_urls_stored_before_the_fix_are_scrubbed_on_read()
    {
        var inv = new Invitation { Slug = "x", Title = "x", PublicToken = "t" };
        inv.Sections.Add(new InvitationSection
        {
            Type = SectionType.Memories, Enabled = true,
            Config = """{"url":"javascript:alert(1)","buttonText":"Go"}"""
        });
        var loc = new InvitationSection { Type = SectionType.Locations, Enabled = true, Config = "{}" };
        loc.Locations.Add(new Location { Name = "V", MapUrl = "javascript:alert(2)" });
        inv.Sections.Add(loc);

        var data = InvitationDataMapper.ToData(inv);
        Assert.Equal("", data.Memories!.Url);
        Assert.Equal("Go", data.Memories.ButtonText);
        Assert.Equal("", data.Locations!.Items[0].Url);
    }

    [Fact]
    public void Null_item_lists_do_not_crash_the_save()
    {
        var inv = new Invitation { Slug = "x", Title = "x", PublicToken = "t" };
        InvitationDataMapper.ApplyData(inv, new InvitationData
        {
            Locations = new LocationsData { Items = null! },
            Gifts = new GiftsData { Items = null! }
        });
        Assert.Equal(2, inv.Sections.Count);
    }

    [Fact]
    public async Task Landing_settings_drop_script_urls()
    {
        using var db = TestSupport.NewDb();
        var admin = TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        var ctrl = TestSupport.NewAdminController(db, admin.Id);
        var result = await ctrl.UpdateLandingSettings(new LandingSettingsDto(
            null, null, null, null, "javascript:alert(1)", "https://facebook.com/x", null, null,
            "javascript:alert(2)"), default);
        var dto = TestSupport.Body<LandingSettingsDto>(result);
        Assert.Null(dto.InstagramUrl);
        Assert.Null(dto.MapEmbedUrl);
        Assert.Equal("https://facebook.com/x", dto.FacebookUrl);
    }

    // ── The couple's editor ─────────────────────────────────

    [Fact]
    public async Task Couple_cannot_change_the_attendee_cap()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db, maxAttendees: 6);
        var ctrl = TestSupport.NewClientController(db, inv.Id);

        var r = await ctrl.UpdateInvitation(new ClientUpdateInvitationRequest("Sofia & Marc",
            new InvitationData { Rsvp = new RsvpData { MaxPeople = 999 } }));

        Assert.IsType<OkObjectResult>(r);
        Assert.Equal(6, (await db.Invitations.SingleAsync()).MaxAttendees);
    }

    [Fact]
    public async Task Omitted_section_is_kept_not_deleted()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        var admin = TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        await TestSupport.NewAdminController(db, admin.Id).UpdateInvitation(inv.Id, new UpdateInvitationRequest(
            inv.Title, inv.Slug, "Wedding", null, 10,
            new InvitationData { Cover = new CoverData { Names = "A & B", Image = "/admin/cover.jpg" } }));

        var ctrl = TestSupport.NewClientController(db, inv.Id);
        await ctrl.UpdateInvitation(new ClientUpdateInvitationRequest("Renamed", new InvitationData { Cover = null }));

        var data = TestSupport.Body<InvitationFull>(await ctrl.GetInvitation()).Data;
        Assert.Equal("/admin/cover.jpg", data.Cover?.Image);
        Assert.Equal("A & B", data.Cover?.Names);
    }

    [Fact]
    public async Task Dashboard_summary_survives_huge_legacy_party_sizes()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        for (var i = 0; i < 3; i++)
            db.Rsvps.Add(new Rsvp { InvitationId = inv.Id, Response = RsvpResponse.Yes, PartySize = int.MaxValue });
        db.SaveChanges();

        var summary = TestSupport.Body<DashboardSummary>(await TestSupport.NewClientController(db, inv.Id).Summary());
        Assert.Equal(int.MaxValue, summary.TotalSeats);
    }

    // ── Overlapping edits ───────────────────────────────────

    private static int VersionOf(IActionResult r) =>
        JsonNode.Parse(System.Text.Json.JsonSerializer.Serialize(((ObjectResult)r).Value))!["contentVersion"]!.GetValue<int>();

    [Fact]
    public async Task A_stale_save_is_refused_instead_of_overwriting_the_other_editor()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        var admin = TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        var couple = TestSupport.NewClientController(db, inv.Id);
        var loaded = TestSupport.Body<InvitationFull>(await couple.GetInvitation());

        // The planner saves first, from the same starting version.
        var adminSave = await TestSupport.NewAdminController(db, admin.Id).UpdateInvitation(inv.Id,
            new UpdateInvitationRequest(inv.Title, inv.Slug, "Wedding", null, 10,
                new InvitationData { Cover = new CoverData { Names = "Planner edit" } }, ExpectedVersion: loaded.ContentVersion));
        Assert.Equal(loaded.ContentVersion + 1, VersionOf(adminSave));

        // The couple's save, made from the older copy, is refused and changes nothing.
        var stale = await couple.UpdateInvitation(new ClientUpdateInvitationRequest("Couple",
            new InvitationData { Cover = new CoverData { Names = "Couple edit" } }, loaded.ContentVersion));
        Assert.IsType<ConflictObjectResult>(stale);
        Assert.Equal("Planner edit", TestSupport.Body<InvitationFull>(await couple.GetInvitation()).Data.Cover!.Names);

        // After reloading, the couple's save goes through.
        var reloaded = TestSupport.Body<InvitationFull>(await couple.GetInvitation());
        var ok = await couple.UpdateInvitation(new ClientUpdateInvitationRequest("Couple",
            new InvitationData { Cover = new CoverData { Names = "Couple edit" } }, reloaded.ContentVersion));
        Assert.Equal(reloaded.ContentVersion + 1, VersionOf(ok));
    }

    [Fact]
    public async Task Saves_without_a_version_still_work_for_older_clients()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        var r = await TestSupport.NewClientController(db, inv.Id).UpdateInvitation(
            new ClientUpdateInvitationRequest("Sofia & Marc", new InvitationData()));
        Assert.Equal(1, VersionOf(r));
    }

    // ── Anonymous RSVP bounds ───────────────────────────────

    private static SubmitRsvpRequest Rsvp(int party, List<RsvpGuestRequest>? guests = null, string? message = null) =>
        new("yes", party, "Walk In", null, null, message, guests ?? []);

    [Fact]
    public async Task Anonymous_party_is_bounded_even_without_an_invitation_cap()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db, maxAttendees: 0);
        var ctrl = TestSupport.NewPublicController(db);

        Assert.IsType<BadRequestObjectResult>(await ctrl.SubmitRsvp(inv.Slug, Rsvp(2_000_000_000)));
        Assert.IsType<BadRequestObjectResult>(await ctrl.SubmitRsvp(inv.Slug, Rsvp(PublicController.AbsolutePartyCap + 1)));
        Assert.IsType<OkObjectResult>(await ctrl.SubmitRsvp(inv.Slug, Rsvp(PublicController.AbsolutePartyCap)));
    }

    [Fact]
    public async Task Oversized_rsvp_payloads_are_400_not_500()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        var ctrl = TestSupport.NewPublicController(db);
        var many = Enumerable.Range(0, 300).Select(i => new RsvpGuestRequest($"G{i}", null, null, null)).ToList();

        Assert.IsType<BadRequestObjectResult>(await ctrl.SubmitRsvp(inv.Slug, Rsvp(1, many)));
        Assert.IsType<BadRequestObjectResult>(await ctrl.SubmitRsvp(inv.Slug, Rsvp(1, message: new string('x', 4001))));
        Assert.IsType<BadRequestObjectResult>(await ctrl.SubmitRsvp(inv.Slug, Rsvp(1, [new RsvpGuestRequest("   ", null, null, null)])));
        Assert.IsType<BadRequestObjectResult>(await ctrl.SubmitRsvp(inv.Slug, Rsvp(1, [new RsvpGuestRequest(new string('n', 257), null, null, null)])));
        Assert.Equal(0, await db.Rsvps.CountAsync());
        Assert.IsType<OkObjectResult>(await ctrl.SubmitRsvp(inv.Slug, Rsvp(1, [new RsvpGuestRequest("Rana", "Adult", null, null)], "Congrats!")));
    }

    [Fact]
    public async Task Demo_request_overlong_fields_are_400_and_nothing_is_saved()
    {
        using var db = TestSupport.NewDb();
        var ctrl = TestSupport.NewPublicController(db);
        var email = new FakeEmailSender(configured: false);
        var smtp = Options.Create(new InvitationPlatform.Api.Services.Email.SmtpOptions());

        Assert.IsType<BadRequestObjectResult>(await ctrl.SubmitDemoRequest(
            new DemoRequestSubmission("Lead", null, null, new string('1', 65), null, null), email, smtp, default));
        Assert.IsType<BadRequestObjectResult>(await ctrl.SubmitDemoRequest(
            new DemoRequestSubmission("Lead", new string('e', 65), "a@b.co", null, null, null), email, smtp, default));
        Assert.Equal(0, await db.DemoRequests.CountAsync());
    }

    // ── Accounts and sessions ───────────────────────────────

    private static ClaimsPrincipal PrincipalOf(string? token) =>
        new(new ClaimsIdentity(new JwtSecurityTokenHandler { MapInboundClaims = true }.ReadJwtToken(token ?? throw new ArgumentNullException(nameof(token))).Claims
            .Select(c => c.Type == "role" ? new Claim(ClaimTypes.Role, c.Value)
                       : c.Type == "nameid" ? new Claim(ClaimTypes.NameIdentifier, c.Value) : c), "test"));

    [Fact]
    public async Task Admin_login_ignores_email_case_and_whitespace()
    {
        using var db = TestSupport.NewDb();
        TestSupport.SeedAdmin(db, "Boss@Example.com", "Str0ngPass!", isSuperAdmin: true);
        var r = await TestSupport.NewAuthController(db).AdminLogin(new LoginRequest("  boss@EXAMPLE.com ", "Str0ngPass!"));
        Assert.Equal("SuperAdmin", TestSupport.Body<LoginResponse>(r).Role);
    }

    [Fact]
    public async Task Sessions_end_when_the_password_changes_or_the_account_is_disabled()
    {
        using var db = TestSupport.NewDb();
        var admin = TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        var token = TestSupport.Body<LoginResponse>(
            await TestSupport.NewAuthController(db).AdminLogin(new LoginRequest("boss@example.com", "Str0ngPass!"))).Token;
        var principal = PrincipalOf(token);

        Assert.Null(await SessionValidator.ValidateAsync(principal, db));

        admin.IsSuperAdmin = false; db.SaveChanges();
        Assert.NotNull(await SessionValidator.ValidateAsync(principal, db));   // demoted
        admin.IsSuperAdmin = true; db.SaveChanges();

        admin.PasswordHash = BCrypt.Net.BCrypt.HashPassword("Another!Pass1"); db.SaveChanges();
        Assert.NotNull(await SessionValidator.ValidateAsync(principal, db));   // password changed

        var fresh = PrincipalOf(TestSupport.Body<LoginResponse>(
            await TestSupport.NewAuthController(db).AdminLogin(new LoginRequest("boss@example.com", "Another!Pass1"))).Token);
        Assert.Null(await SessionValidator.ValidateAsync(fresh, db));
        admin.IsActive = false; db.SaveChanges();
        Assert.NotNull(await SessionValidator.ValidateAsync(fresh, db));      // deactivated
    }

    [Fact]
    public async Task Client_token_carries_pending_password_change_and_change_returns_a_new_token()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        var admin = TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        await TestSupport.NewAdminController(db, admin.Id).CreateClient(
            new CreateClientRequest(inv.Id, "couple@example.com", "Initial!1", "Couple", null));

        var auth = TestSupport.NewAuthController(db);
        var login = TestSupport.Body<LoginResponse>(await auth.ClientLogin(new LoginRequest("couple@example.com", "Initial!1")));
        Assert.Contains(new JwtSecurityTokenHandler().ReadJwtToken(login.Token).Claims,
            c => c.Type == JwtTokenService.MustChangePasswordClaim && c.Value == "true");

        var client = await db.ClientAccounts.SingleAsync();
        auth.ControllerContext = new ControllerContext { HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext
            { User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, client.Id.ToString())], "t")) } };
        auth.HttpContext.Request.Headers[AuthCookies.BearerModeHeader] = "bearer";   // an API client
        var changed = await auth.ChangeClientPassword(new ChangePasswordRequest(null, "Couple!Pass2"));
        var body = JsonNode.Parse(System.Text.Json.JsonSerializer.Serialize(Assert.IsType<OkObjectResult>(changed).Value))!;
        var newToken = body["token"]!.GetValue<string>();
        Assert.DoesNotContain(new JwtSecurityTokenHandler().ReadJwtToken(newToken).Claims,
            c => c.Type == JwtTokenService.MustChangePasswordClaim);
        Assert.Null(await SessionValidator.ValidateAsync(PrincipalOf(newToken), db));
        Assert.NotNull(await SessionValidator.ValidateAsync(PrincipalOf(login.Token), db));  // old one is dead
    }

    [Fact]
    public async Task Short_client_passwords_are_refused()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        var admin = TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        Assert.IsType<BadRequestObjectResult>(await TestSupport.NewAdminController(db, admin.Id).CreateClient(
            new CreateClientRequest(inv.Id, "couple@example.com", "short1", "Couple", null)));
    }

    private static DatabaseSeeder Seeder(InvitationPlatform.Infrastructure.Data.AppDbContext db, string email) =>
        new(db, Options.Create(new SuperAdminSettings { Email = email, Password = "FromEnv!Pass1" }),
            NullLogger<DatabaseSeeder>.Instance);

    [Fact]
    public async Task Seeder_does_not_recreate_a_super_admin_whose_email_was_changed()
    {
        using var db = TestSupport.NewDb();
        await Seeder(db, "owner@example.com").SeedAsync();
        var owner = await db.AdminAccounts.SingleAsync();
        owner.Email = "new-address@example.com";          // changed in the app
        db.SaveChanges();

        await Seeder(db, "owner@example.com").SeedAsync(); // next restart, .env unchanged

        Assert.Equal(1, await db.AdminAccounts.CountAsync());
    }

    [Fact]
    public async Task Seeder_matches_the_configured_email_case_insensitively()
    {
        using var db = TestSupport.NewDb();
        await Seeder(db, " Owner@Example.com ").SeedAsync();
        Assert.Equal("owner@example.com", (await db.AdminAccounts.SingleAsync()).Email);
        await Seeder(db, "OWNER@example.com").SeedAsync();
        Assert.Equal(1, await db.AdminAccounts.CountAsync());
    }

    // ── Guest-link guessing ─────────────────────────────────

    private sealed class ManualClock : TimeProvider
    {
        public DateTimeOffset Now = DateTimeOffset.UnixEpoch;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    [Fact]
    public void Guest_link_guard_blocks_after_repeated_misses_and_forgets_them_later()
    {
        var clock = new ManualClock();
        var guard = new GuestLinkGuard(clock);
        for (var i = 0; i < GuestLinkGuard.MaxMisses - 1; i++) guard.RecordMiss("10.0.0.1");
        Assert.False(guard.IsBlocked("10.0.0.1"));
        guard.RecordMiss("10.0.0.1");
        Assert.True(guard.IsBlocked("10.0.0.1"));
        Assert.False(guard.IsBlocked("10.0.0.2"));            // other callers unaffected

        clock.Now += GuestLinkGuard.Window;
        Assert.False(guard.IsBlocked("10.0.0.1"));            // the window has passed
    }

    [Fact]
    public async Task Many_successful_guest_lookups_from_one_address_are_never_refused()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        TestSupport.SeedGuest(db, inv.Id, "Maya Haddad", "maya-haddad");
        var services = new Microsoft.Extensions.DependencyInjection.ServiceCollection()
            .AddSingleton(new GuestLinkGuard()).BuildServiceProvider();
        var ctrl = TestSupport.NewPublicController(db);
        ctrl.HttpContext.RequestServices = services;
        ctrl.HttpContext.Connection.RemoteIpAddress = System.Net.IPAddress.Parse("10.1.1.1");

        // A whole venue opening real invitations through one shared address.
        for (var i = 0; i < 200; i++)
            Assert.IsType<OkObjectResult>(await ctrl.GetByGuestKey("maya-haddad"));

        // Guessing is what gets stopped.
        for (var i = 0; i < GuestLinkGuard.MaxMisses; i++)
            Assert.IsType<NotFoundObjectResult>(await ctrl.GetByGuestKey($"nobody-{i}"));
        var blocked = Assert.IsType<ObjectResult>(await ctrl.GetByGuestKey("maya-haddad"));
        Assert.Equal(429, blocked.StatusCode);
    }

    [Fact]
    public void Login_guard_pauses_one_account_on_one_network_without_locking_out_the_owner()
    {
        var clock = new ManualClock();
        var guard = new LoginGuard(clock);
        for (var i = 0; i < LoginGuard.MaxPerAccountAndIp; i++) guard.RecordFailure("client:+96181727597", "10.0.0.1");
        Assert.NotNull(guard.RetryAfter("client:+96181727597", "10.0.0.1"));   // the guesser is paused
        Assert.Null(guard.RetryAfter("client:+96181727597", "10.0.0.2"));      // the owner elsewhere is not
        Assert.Null(guard.RetryAfter("client:someone-else@x.test", "10.0.0.1")); // neither is a neighbour

        clock.Now += LoginGuard.Window;
        Assert.Null(guard.RetryAfter("client:+96181727597", "10.0.0.1"));      // the window has passed
    }

    [Fact]
    public void Login_guard_catches_guessing_spread_over_many_addresses_and_many_accounts()
    {
        var guard = new LoginGuard(new ManualClock());
        for (var i = 0; i < LoginGuard.MaxPerAccount; i++) guard.RecordFailure("admin:boss@x.test", $"10.0.{i / 250}.{i % 250}");
        Assert.NotNull(guard.RetryAfter("admin:boss@x.test", "10.9.9.9"));

        for (var i = 0; i < LoginGuard.MaxPerIp; i++) guard.RecordFailure($"client:c{i}@x.test", "10.5.5.5");
        Assert.NotNull(guard.RetryAfter("client:fresh@x.test", "10.5.5.5"));
    }

    [Fact]
    public async Task Correct_sign_ins_from_one_shared_address_are_never_refused_but_guessing_is()
    {
        using var db = TestSupport.NewDb();
        TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        var services = new Microsoft.Extensions.DependencyInjection.ServiceCollection()
            .AddSingleton(new LoginGuard()).BuildServiceProvider();
        AuthController Auth()
        {
            var c = TestSupport.NewAuthController(db);
            c.ControllerContext = new ControllerContext { HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext { RequestServices = services } };
            c.HttpContext.Connection.RemoteIpAddress = System.Net.IPAddress.Parse("10.1.1.1");
            return c;
        }

        // A carrier address shared by many people, all typing their password correctly.
        for (var i = 0; i < 60; i++)
            Assert.IsType<OkObjectResult>(await Auth().AdminLogin(new LoginRequest("boss@example.com", "Str0ngPass!")));

        for (var i = 0; i < LoginGuard.MaxPerAccountAndIp; i++)
            Assert.IsType<UnauthorizedObjectResult>(await Auth().AdminLogin(new LoginRequest("boss@example.com", "guess" + i)));
        // Paused before the password is even checked: the right one is refused too, from here.
        var paused = Assert.IsType<ObjectResult>(await Auth().AdminLogin(new LoginRequest("boss@example.com", "Str0ngPass!")));
        Assert.Equal(429, paused.StatusCode);
    }

    // ── Slugs ───────────────────────────────────────────────

    [Theory]
    [InlineData("sofia-and-marc", true)]
    [InlineData("Inv_2027.v2~a", true)]
    [InlineData("", false)]
    [InlineData("..", false)]
    [InlineData("a/b", false)]
    [InlineData("hello world", false)]
    [InlineData("<script>", false)]
    public void Invitation_slug_rule(string slug, bool ok) => Assert.Equal(ok, AdminController.IsValidSlug(slug));

    // ── Media ───────────────────────────────────────────────

    private static byte[] Png(int w, int h)
    {
        using var img = new Image<Rgba32>(w, h);
        using var ms = new MemoryStream();
        img.SaveAsPng(ms);
        return ms.ToArray();
    }

    /// <summary>A valid PNG whose header claims w×h pixels while the file is a few KB.</summary>
    private static byte[] BombPng(int w, int h)
    {
        static byte[] Chunk(string type, byte[] data)
        {
            var td = System.Text.Encoding.ASCII.GetBytes(type).Concat(data).ToArray();
            uint c = 0xffffffff;
            foreach (var b in td) { c ^= b; for (var k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xedb88320 ^ (c >> 1) : c >> 1; }
            c ^= 0xffffffff;
            var len = BitConverter.GetBytes(data.Length); Array.Reverse(len);
            var crc = BitConverter.GetBytes(c); Array.Reverse(crc);
            return len.Concat(td).Concat(crc).ToArray();
        }
        var ihdr = new byte[13];
        BitConverter.GetBytes(w).Reverse().ToArray().CopyTo(ihdr, 0);
        BitConverter.GetBytes(h).Reverse().ToArray().CopyTo(ihdr, 4);
        ihdr[8] = 1;                                   // 1-bit grayscale
        using var z = new MemoryStream();
        using (var zs = new ZLibStream(z, CompressionLevel.SmallestSize, leaveOpen: true))
        {
            var row = new byte[(w + 7) / 8 + 1];
            for (var y = 0; y < h; y++) zs.Write(row);
        }
        return new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }
            .Concat(Chunk("IHDR", ihdr)).Concat(Chunk("IDAT", z.ToArray())).Concat(Chunk("IEND", [])).ToArray();
    }

    private static Task<MediaDto> Upload(MediaService svc, Guid inv, byte[] bytes, string type = "image/png") =>
        svc.UploadAsync(inv, new MemoryStream(bytes), "f", type, bytes.Length);

    [Fact]
    public async Task Decompression_bomb_is_refused_before_decoding()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        var bomb = BombPng(20000, 20000);
        Assert.True(bomb.Length < 1_000_000);
        var ex = await Assert.ThrowsAsync<MediaException>(() => Upload(TestSupport.NewMediaService(db), inv.Id, bomb));
        Assert.Contains("too large", ex.Message);
    }

    [Fact]
    public async Task Formats_outside_the_allow_list_are_refused_even_when_mislabelled()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        using var img = new Image<Rgba32>(8, 8);
        using var tiff = new MemoryStream();
        img.SaveAsTiff(tiff);                             // TIFF bytes declared as PNG
        await Assert.ThrowsAsync<MediaException>(() => Upload(TestSupport.NewMediaService(db), inv.Id, tiff.ToArray()));
        // A "GIF" that is not one is no longer stored raw.
        await Assert.ThrowsAsync<MediaException>(() =>
            Upload(TestSupport.NewMediaService(db), inv.Id, "<html>not a gif</html>"u8.ToArray(), "image/gif"));
        Assert.Equal(0, await db.UserMedia.CountAsync());
    }

    [Fact]
    public async Task Storage_quota_is_enforced_per_invitation()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        var first = await Upload(TestSupport.NewMediaService(db), inv.Id, Png(4, 4));
        // Budget exactly what is already used: the next upload, however small, must not fit.
        var svc = new MediaService(db, new FakeFileStorage(),
            Options.Create(new MediaOptions { MaxBytesPerInvitation = first.ByteSize }), NullLogger<MediaService>.Instance);
        var ex = await Assert.ThrowsAsync<MediaException>(() => Upload(svc, inv.Id, Png(64, 48)));
        Assert.Contains("storage limit", ex.Message);
        // A normal-sized photo still works under the default limits.
        Assert.Equal("image/webp", (await Upload(TestSupport.NewMediaService(db), inv.Id, Png(40, 30))).ContentType);
    }

    [Fact]
    public async Task Deleting_an_invitation_removes_its_files()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        var other = TestSupport.SeedInvitation(db, slug: "other");
        var admin = TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        var storage = new FakeFileStorage();
        var svc = TestSupport.NewMediaService(db, storage);
        await Upload(svc, inv.Id, Png(5, 5));
        await Upload(svc, other.Id, Png(6, 6));
        Assert.Equal(2, storage.Count);

        Assert.IsType<NoContentResult>(await TestSupport.NewAdminController(db, admin.Id).DeleteInvitation(inv.Id, svc));
        Assert.Equal(1, storage.Count);                   // only the other invitation's file remains
    }
}
