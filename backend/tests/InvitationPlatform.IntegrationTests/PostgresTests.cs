using System.Security.Claims;
using InvitationPlatform.Api.Auth;
using InvitationPlatform.Api.Controllers;
using InvitationPlatform.Api.Dtos;
using InvitationPlatform.Api.Services;
using InvitationPlatform.Api.Services.Media;
using InvitationPlatform.Api.Services.Storage;
using InvitationPlatform.Domain.Entities;
using InvitationPlatform.Domain.Enums;
using InvitationPlatform.Infrastructure.Data;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Testcontainers.PostgreSql;
using Xunit;

namespace InvitationPlatform.IntegrationTests;

/// <summary>One PostgreSQL (same major version as production) for the whole run, migrated once.</summary>
public sealed class PostgresFixture : IAsyncLifetime
{
    private readonly PostgreSqlContainer _pg = new PostgreSqlBuilder().WithImage("postgres:18-alpine").Build();
    public string ConnectionString => _pg.GetConnectionString();

    public AppDbContext NewDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseNpgsql(ConnectionString, o => o.MigrationsAssembly("InvitationPlatform.Infrastructure")).Options);

    public async Task InitializeAsync()
    {
        await _pg.StartAsync();
        await using var db = NewDb();
        await db.Database.MigrateAsync();
    }

    public Task DisposeAsync() => _pg.DisposeAsync().AsTask();
}

[CollectionDefinition("postgres")]
public class PostgresCollection : ICollectionFixture<PostgresFixture>;

[Collection("postgres")]
public class PostgresTests(PostgresFixture pg)
{
    private static string Unique(string p) => $"{p}-{Guid.NewGuid():N}"[..Math.Min(40, p.Length + 33)];

    private static async Task<(AdminAccount admin, Invitation inv)> SeedAsync(AppDbContext db)
    {
        var admin = new AdminAccount
        {
            Email = $"{Guid.NewGuid():N}@Example.com", PasswordHash = BCrypt.Net.BCrypt.HashPassword("Str0ngPass!"),
            FullName = "Boss", IsActive = true, IsSuperAdmin = true
        };
        db.AdminAccounts.Add(admin);
        await db.SaveChangesAsync();
        var inv = new Invitation
        {
            CreatedBy = admin.Id, Slug = Unique("inv"), Title = "Test", PublicToken = Guid.NewGuid().ToString("N"),
            Status = InvitationStatus.Published, MaxAttendees = 6
        };
        db.Invitations.Add(inv);
        await db.SaveChangesAsync();
        return (admin, inv);
    }

    private static T WithUser<T>(T ctrl, ClaimsPrincipal user, IServiceProvider? services = null) where T : ControllerBase
    {
        ctrl.ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = user } };
        if (services is not null) ctrl.HttpContext.RequestServices = services;
        return ctrl;
    }

    private static ClaimsPrincipal Admin(Guid id) => new(new ClaimsIdentity(
        [new Claim(ClaimTypes.NameIdentifier, id.ToString()), new Claim(ClaimTypes.Role, "SuperAdmin")], "test"));

    private static ClaimsPrincipal Client(Guid invitationId) => new(new ClaimsIdentity(
        [new Claim("invitation_id", invitationId.ToString()), new Claim(ClaimTypes.Role, "Client")], "test"));

    [Fact]
    public async Task Migrations_match_the_model()
    {
        await using var db = pg.NewDb();
        Assert.Empty(await db.Database.GetPendingMigrationsAsync());
        Assert.False(db.Database.HasPendingModelChanges(), "The model has changes no migration covers.");
    }

    [Fact]
    public async Task Guest_slugs_are_unique_across_invitations_but_legacy_blanks_are_allowed()
    {
        await using var db = pg.NewDb();
        var (_, a) = await SeedAsync(db);
        var (_, b) = await SeedAsync(db);
        var slug = Unique("maya-haddad");
        db.Guests.Add(new Guest { InvitationId = a.Id, Name = "Maya", Slug = slug, Token = Guid.NewGuid().ToString("N") });
        db.Guests.Add(new Guest { InvitationId = a.Id, Name = "Legacy 1", Slug = "", Token = Guid.NewGuid().ToString("N") });
        db.Guests.Add(new Guest { InvitationId = b.Id, Name = "Legacy 2", Slug = "", Token = Guid.NewGuid().ToString("N") });
        await db.SaveChangesAsync();

        await using var db2 = pg.NewDb();
        db2.Guests.Add(new Guest { InvitationId = b.Id, Name = "Maya", Slug = slug, Token = Guid.NewGuid().ToString("N") });
        var ex = await Assert.ThrowsAsync<DbUpdateException>(() => db2.SaveChangesAsync());
        Assert.Contains("IX_guests_slug", ex.InnerException!.Message);
    }

    [Fact]
    public async Task Simultaneous_content_saves_cannot_both_win()
    {
        await using var first = pg.NewDb();
        var (_, inv) = await SeedAsync(first);
        await using var second = pg.NewDb();
        var stale = await second.Invitations.SingleAsync(i => i.Id == inv.Id);   // loaded before the first save

        var fresh = await first.Invitations.SingleAsync(i => i.Id == inv.Id);
        fresh.Title = "First"; fresh.ContentVersion++;
        await first.SaveChangesAsync();

        stale.Title = "Second"; stale.ContentVersion++;
        await Assert.ThrowsAsync<DbUpdateConcurrencyException>(() => second.SaveChangesAsync());
        await using var check = pg.NewDb();
        Assert.Equal("First", (await check.Invitations.SingleAsync(i => i.Id == inv.Id)).Title);
    }

    [Fact]
    public async Task A_stale_editor_gets_409_through_the_controllers()
    {
        await using var db = pg.NewDb();
        var (admin, inv) = await SeedAsync(db);
        var adminCtrl = WithUser(new AdminController(db), Admin(admin.Id));
        var full = (InvitationFull)((OkObjectResult)await adminCtrl.GetInvitation(inv.Id)).Value!;

        await using var db2 = pg.NewDb();
        var coupleCtrl = WithUser(new ClientController(db2), Client(inv.Id));
        Assert.IsType<OkObjectResult>(await coupleCtrl.UpdateInvitation(new ClientUpdateInvitationRequest("Couple", new InvitationData(), full.ContentVersion)));
        var stale = await adminCtrl.UpdateInvitation(inv.Id, new UpdateInvitationRequest(full.Title, full.Slug, "Wedding", null, 6, new InvitationData(), ExpectedVersion: full.ContentVersion));
        Assert.IsType<ConflictObjectResult>(stale);
    }

    [Fact]
    public async Task Deleting_an_invitation_removes_everything_it_owns()
    {
        await using var db = pg.NewDb();
        var (admin, inv) = await SeedAsync(db);
        var guest = new Guest { InvitationId = inv.Id, Name = "Maya", Slug = Unique("g"), Token = Guid.NewGuid().ToString("N"), Status = GuestRsvpStatus.Accepted, SelectedAttendees = 2 };
        db.Guests.Add(guest);
        await db.SaveChangesAsync();
        db.GuestSeats.Add(new GuestSeat { GuestId = guest.Id, SeatIndex = 1, TableNumber = 1 });
        db.Rsvps.Add(new Rsvp { InvitationId = inv.Id, GuestId = guest.Id, Response = RsvpResponse.Yes, PartySize = 2 });
        var media = new UserMedia { InvitationId = inv.Id, Kind = MediaKind.Image, OriginalFileName = "plan.webp", StoredFileName = "x.webp", ContentType = "image/webp", ByteSize = 10, ContentHash = Guid.NewGuid().ToString("N") };
        db.UserMedia.Add(media);
        await db.SaveChangesAsync();
        inv.SeatingMapMediaId = media.Id;                   // the seating map points at its own upload
        await db.SaveChangesAsync();

        var ctrl = WithUser(new AdminController(db), Admin(admin.Id));
        var storage = new NullStorage();
        var svc = new MediaService(db, storage, Options.Create(new MediaOptions()), NullLogger<MediaService>.Instance);
        Assert.IsType<NoContentResult>(await ctrl.DeleteInvitation(inv.Id, svc));

        await using var check = pg.NewDb();
        Assert.False(await check.Invitations.AnyAsync(i => i.Id == inv.Id));
        Assert.False(await check.Guests.AnyAsync(g => g.InvitationId == inv.Id));
        Assert.False(await check.GuestSeats.AnyAsync(s => s.GuestId == guest.Id));
        Assert.False(await check.Rsvps.AnyAsync(r => r.InvitationId == inv.Id));
        Assert.False(await check.UserMedia.AnyAsync(m => m.InvitationId == inv.Id));
        Assert.Equal(inv.Id.ToString(), storage.DeletedFolder);
    }

    [Fact]
    public async Task Provider_specific_queries_run_on_postgres()
    {
        await using var db = pg.NewDb();
        var (admin, inv) = await SeedAsync(db);
        var http = new HttpContextAccessor();
        await using var sp = new ServiceCollection().AddSingleton(db).AddSingleton<IHttpContextAccessor>(http)
            .AddScoped<AuditLogger>().BuildServiceProvider();

        // Case-insensitive admin email match (lower() in SQL) + sign-in audit entries.
        var auth = new AuthController(db, new JwtTokenService(new JwtSettings { Key = new string('k', 64) }));
        auth.ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { RequestServices = sp } };
        http.HttpContext = auth.HttpContext;
        Assert.IsType<OkObjectResult>(await auth.AdminLogin(new LoginRequest(admin.Email.ToUpperInvariant(), "Str0ngPass!")));

        // Activity log projection (joins admin and invitation).
        var adminCtrl = WithUser(new AdminController(db), Admin(admin.Id), sp);
        http.HttpContext = adminCtrl.HttpContext;
        await adminCtrl.Publish(inv.Id);
        var log = (List<AuditEntryDto>)((OkObjectResult)await adminCtrl.ListAudit(null)).Value!;
        Assert.Contains(log, e => e.Action == "invitation.publish" && e.InvitationTitle == "Test" && e.AdminName == "Boss");
        Assert.Contains(log, e => e.Action == "admin.login");

        // Storage quota sum, and the dashboard's seat total.
        var svc = new MediaService(db, new NullStorage(), Options.Create(new MediaOptions()), NullLogger<MediaService>.Instance);
        using var img = new SixLabors.ImageSharp.Image<SixLabors.ImageSharp.PixelFormats.Rgba32>(8, 8);
        using var ms = new MemoryStream();
        SixLabors.ImageSharp.ImageExtensions.SaveAsPng(img, ms);
        var bytes = ms.ToArray();
        Assert.Equal("image/webp", (await svc.UploadAsync(inv.Id, new MemoryStream(bytes), "a.png", "image/png", bytes.Length)).ContentType);

        db.Rsvps.Add(new Rsvp { InvitationId = inv.Id, Response = RsvpResponse.Yes, PartySize = 3 });
        await db.SaveChangesAsync();
        var summary = (DashboardSummary)((OkObjectResult)await WithUser(new ClientController(db), Client(inv.Id)).Summary()).Value!;
        Assert.Equal(3, summary.TotalSeats);
    }

    [Fact]
    public async Task Retention_runs_on_postgres()
    {
        await using var db = pg.NewDb();
        var (_, inv) = await SeedAsync(db);
        db.Rsvps.Add(new Rsvp { InvitationId = inv.Id, IpAddress = "1.2.3.4", UserAgent = "UA", CreatedAt = DateTime.UtcNow.AddDays(-120) });
        await db.SaveChangesAsync();
        var r = await RetentionService.PurgeAsync(db, new RetentionOptions(), DateTime.UtcNow);
        Assert.True(r.RsvpsCleared >= 1);
        await using var check = pg.NewDb();
        Assert.False(await check.Rsvps.AnyAsync(x => x.InvitationId == inv.Id && x.IpAddress != null));
    }

    private sealed class NullStorage : IFileStorage
    {
        public string? DeletedFolder;
        public Task SaveAsync(string relativePath, Stream content, CancellationToken ct = default) => Task.CompletedTask;
        public Task<Stream?> OpenReadAsync(string relativePath, CancellationToken ct = default) => Task.FromResult<Stream?>(null);
        public Task<bool> DeleteAsync(string relativePath, CancellationToken ct = default) => Task.FromResult(true);
        public Task<bool> ExistsAsync(string relativePath, CancellationToken ct = default) => Task.FromResult(false);
        public Task DeleteFolderAsync(string relativePath, CancellationToken ct = default) { DeletedFolder = relativePath; return Task.CompletedTask; }
    }
}
