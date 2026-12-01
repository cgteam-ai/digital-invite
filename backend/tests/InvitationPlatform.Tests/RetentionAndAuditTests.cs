using System.Security.Claims;
using InvitationPlatform.Api.Dtos;
using InvitationPlatform.Api.Services;
using InvitationPlatform.Domain.Entities;
using InvitationPlatform.Domain.Enums;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace InvitationPlatform.Tests;

public class RetentionTests
{
    private static readonly DateTime Now = new(2027, 6, 1, 12, 0, 0, DateTimeKind.Utc);

    [Fact]
    public async Task Ip_and_browser_are_cleared_after_90_days_and_nothing_else_is_touched()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        db.Rsvps.AddRange(
            new Rsvp { InvitationId = inv.Id, ContactName = "Old", IpAddress = "1.1.1.1", UserAgent = "UA", CreatedAt = Now.AddDays(-91), Response = RsvpResponse.Yes, PartySize = 2 },
            new Rsvp { InvitationId = inv.Id, ContactName = "New", IpAddress = "2.2.2.2", UserAgent = "UA", CreatedAt = Now.AddDays(-10) });
        db.DemoRequests.AddRange(
            new DemoRequest { Name = "Old lead", IpAddress = "3.3.3.3", CreatedAt = Now.AddDays(-100) },
            new DemoRequest { Name = "New lead", IpAddress = "4.4.4.4", CreatedAt = Now.AddDays(-5) });
        db.SaveChanges();

        var r = await RetentionService.PurgeAsync(db, new RetentionOptions(), Now);

        Assert.Equal(1, r.RsvpsCleared);
        Assert.Equal(1, r.DemoIpsCleared);
        var old = await db.Rsvps.SingleAsync(x => x.ContactName == "Old");
        Assert.Null(old.IpAddress); Assert.Null(old.UserAgent);
        Assert.Equal(2, old.PartySize);                              // the reply itself is kept
        Assert.Equal("2.2.2.2", (await db.Rsvps.SingleAsync(x => x.ContactName == "New")).IpAddress);
        Assert.Null((await db.DemoRequests.SingleAsync(x => x.Name == "Old lead")).IpAddress);
        Assert.Equal("4.4.4.4", (await db.DemoRequests.SingleAsync(x => x.Name == "New lead")).IpAddress);
    }

    [Fact]
    public async Task Demo_requests_and_audit_entries_older_than_12_months_are_deleted()
    {
        using var db = TestSupport.NewDb();
        db.DemoRequests.AddRange(
            new DemoRequest { Name = "Ancient", CreatedAt = Now.AddMonths(-13) },
            new DemoRequest { Name = "Recent", CreatedAt = Now.AddMonths(-11) });
        db.AuditLog.AddRange(
            new AuditLog { Action = "invitation.update", CreatedAt = Now.AddMonths(-13) },
            new AuditLog { Action = "invitation.update", CreatedAt = Now.AddMonths(-2) });
        db.SaveChanges();

        var r = await RetentionService.PurgeAsync(db, new RetentionOptions(), Now);

        Assert.Equal(1, r.DemoRequestsDeleted);
        Assert.Equal(1, r.AuditEntriesDeleted);
        Assert.Equal("Recent", (await db.DemoRequests.SingleAsync()).Name);
        Assert.Equal(1, await db.AuditLog.CountAsync());
    }

    [Fact]
    public async Task A_second_run_finds_nothing_left_to_do()
    {
        using var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        db.Rsvps.Add(new Rsvp { InvitationId = inv.Id, IpAddress = "1.1.1.1", CreatedAt = Now.AddDays(-200) });
        db.SaveChanges();
        await RetentionService.PurgeAsync(db, new RetentionOptions(), Now);
        Assert.Equal(new RetentionResult(0, 0, 0, 0), await RetentionService.PurgeAsync(db, new RetentionOptions(), Now));
    }
}

public class AuditLogTests
{
    /// <summary>An admin controller whose request carries the services the audit log needs.</summary>
    private static (Api.Controllers.AdminController ctrl, ServiceProvider sp) Admin(Infrastructure.Data.AppDbContext db, Guid adminId)
    {
        var ctrl = TestSupport.NewAdminController(db, adminId);
        var accessor = new HttpContextAccessor { HttpContext = ctrl.HttpContext };
        var sp = new ServiceCollection().AddSingleton(db).AddSingleton<IHttpContextAccessor>(accessor)
            .AddScoped<AuditLogger>().BuildServiceProvider();
        ctrl.HttpContext.RequestServices = sp;
        ctrl.HttpContext.Connection.RemoteIpAddress = System.Net.IPAddress.Parse("203.0.113.7");
        return (ctrl, sp);
    }

    [Fact]
    public async Task Team_changes_are_logged_with_who_when_and_where()
    {
        using var db = TestSupport.NewDb();
        var admin = TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        var inv = TestSupport.SeedInvitation(db);
        var (ctrl, sp) = Admin(db, admin.Id);
        using var _ = sp;

        await ctrl.Publish(inv.Id);
        await ctrl.UpdateInvitation(inv.Id, new UpdateInvitationRequest(inv.Title, inv.Slug, "Wedding", null, 10, new InvitationData()));
        await ctrl.Unpublish(inv.Id);

        var entries = TestSupport.Body<List<AuditEntryDto>>(await ctrl.ListAudit(inv.Id));
        Assert.Equal(new[] { "invitation.unpublish", "invitation.update", "invitation.publish" }, entries.Select(e => e.Action));
        Assert.All(entries, e =>
        {
            Assert.Equal("boss@example.com", e.AdminEmail);
            Assert.Equal("203.0.113.7", e.IpAddress);
            Assert.Equal(inv.Id, e.InvitationId);
        });
    }

    [Fact]
    public async Task Deleting_an_invitation_keeps_its_log_entry()
    {
        using var db = TestSupport.NewDb();
        var admin = TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        var inv = TestSupport.SeedInvitation(db);
        var (ctrl, sp) = Admin(db, admin.Id);
        using var _ = sp;

        await ctrl.DeleteInvitation(inv.Id, TestSupport.NewMediaService(db));

        var entry = Assert.Single(TestSupport.Body<List<AuditEntryDto>>(await ctrl.ListAudit(null)));
        Assert.Equal("invitation.delete", entry.Action);
        Assert.Equal(inv.Id, entry.EntityId);
        Assert.Contains(inv.Slug, entry.Details);
    }

    [Fact]
    public async Task Password_resets_are_logged_without_the_password()
    {
        using var db = TestSupport.NewDb();
        var admin = TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        var inv = TestSupport.SeedInvitation(db);
        var (ctrl, sp) = Admin(db, admin.Id);
        using var _ = sp;
        var created = await ctrl.CreateClient(new CreateClientRequest(inv.Id, "couple@example.com", "Initial!Pass1", "Couple", null));
        var clientId = (await db.ClientAccounts.SingleAsync()).Id;

        await ctrl.UpdateClientCredentials(clientId, new UpdateClientCredentialsRequest(null, "SecretReset!99"));

        var log = TestSupport.Body<List<AuditEntryDto>>(await ctrl.ListAudit(null));
        Assert.Contains(log, e => e.Action == "client.create");
        var reset = Assert.Single(log, e => e.Action == "client.credentials");
        Assert.Contains("\"passwordReset\":true", reset.Details);
        Assert.DoesNotContain(log, e => (e.Details ?? "").Contains("SecretReset") || (e.Details ?? "").Contains("Initial!Pass1"));
    }

    [Fact]
    public async Task Sign_ins_are_logged_including_failed_ones()
    {
        using var db = TestSupport.NewDb();
        var admin = TestSupport.SeedAdmin(db, "boss@example.com", "Str0ngPass!", isSuperAdmin: true);
        var auth = TestSupport.NewAuthController(db);
        auth.ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() };
        var accessor = new HttpContextAccessor { HttpContext = auth.HttpContext };
        using var sp = new ServiceCollection().AddSingleton(db).AddSingleton<IHttpContextAccessor>(accessor)
            .AddScoped<AuditLogger>().BuildServiceProvider();
        auth.HttpContext.RequestServices = sp;

        await auth.AdminLogin(new LoginRequest("boss@example.com", "wrong-password"));
        await auth.AdminLogin(new LoginRequest("boss@example.com", "Str0ngPass!"));

        var rows = await db.AuditLog.OrderBy(a => a.Id).ToListAsync();
        Assert.Equal(new[] { "admin.login_failed", "admin.login" }, rows.Select(r => r.Action));
        Assert.Equal(admin.Id, rows[1].AdminId);
        Assert.DoesNotContain("wrong-password", rows[0].Details);
    }
}
