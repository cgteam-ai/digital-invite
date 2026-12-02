using System.Text.Json;
using System.Text.Json.Nodes;
using InvitationPlatform.Api.Dtos;
using InvitationPlatform.Domain.Entities;
using InvitationPlatform.Domain.Enums;
using InvitationPlatform.Infrastructure.Data;
using Microsoft.AspNetCore.Mvc;

namespace InvitationPlatform.Tests;

/// <summary>
/// The interactive seating map: the couple uploads the venue plan, places a marker on each table,
/// and a guest who looks up their name sees their table highlighted on it. The plain table-number
/// experience must be untouched whenever the map is off or incomplete.
/// </summary>
public class SeatingMapTests
{
    private const string Token = "seating-token-abcdefgh";

    private static (AppDbContext db, Invitation inv) Seed(int tables = 44)
    {
        var db = TestSupport.NewDb();
        var inv = TestSupport.SeedInvitation(db);
        inv.SeatingEnabled = true;
        inv.SeatingToken = Token;
        inv.TableCount = tables;
        inv.Status = InvitationStatus.Published;
        db.SaveChanges();
        return (db, inv);
    }

    private static UserMedia Image(AppDbContext db, Guid invitationId, string contentType = "image/webp",
        MediaKind kind = MediaKind.Image)
    {
        var m = new UserMedia
        {
            Id = Guid.NewGuid(), InvitationId = invitationId, Kind = kind, ContentType = contentType,
            OriginalFileName = "venue.png", StoredFileName = Guid.NewGuid().ToString("N") + ".webp",
            ContentHash = Guid.NewGuid().ToString("N"), ByteSize = 1234, Width = 670, Height = 547
        };
        db.UserMedia.Add(m);
        db.SaveChanges();
        return m;
    }

    private static JsonNode? GuestMap(IActionResult info)
    {
        var ok = Assert.IsType<OkObjectResult>(info);
        return JsonNode.Parse(JsonSerializer.Serialize(ok.Value, new JsonSerializerOptions(JsonSerializerDefaults.Web)))!["map"];
    }

    private static List<SeatingMarkerDto> Markers(params (int t, double x, double y)[] m) =>
        m.Select(v => new SeatingMarkerDto(v.t, v.x, v.y)).ToList();

    // ── Default: nothing changes for anyone ─────────────────

    [Fact]
    public async Task Without_a_map_the_guest_page_gets_exactly_what_it_did_before()
    {
        var (db, _) = Seed();
        var info = Assert.IsType<OkObjectResult>(await TestSupport.NewPublicSeatingController(db).GetInfo(Token, default));
        var json = JsonNode.Parse(JsonSerializer.Serialize(info.Value, new JsonSerializerOptions(JsonSerializerDefaults.Web)))!;
        Assert.Equal(44, (int)json["tableCount"]!);
        Assert.Null(json["map"]);   // the page falls back to the plain table number
    }

    [Fact]
    public async Task The_couple_sees_an_empty_map_until_they_set_one_up()
    {
        var (db, inv) = Seed();
        var plan = TestSupport.Body<SeatingPlanDto>(await TestSupport.NewClientSeatingController(db, inv.Id).GetPlan(default));
        Assert.NotNull(plan.Map);
        Assert.False(plan.Map!.Enabled);
        Assert.Null(plan.Map.ImageUrl);
        Assert.Empty(plan.Map.Markers);
    }

    // ── Saving and showing the map ──────────────────────────

    [Fact]
    public async Task Markers_saved_by_the_couple_reach_the_guest_on_the_image_they_belong_to()
    {
        var (db, inv) = Seed();
        var img = Image(db, inv.Id);
        var saved = TestSupport.Body<SeatingMapDto>(await TestSupport.NewClientSeatingController(db, inv.Id)
            .UpdateMap(new UpdateSeatingMapRequest(true, img.Id, Markers((12, 0.388, 0.385), (1, 0.08, 0.24))), default));

        Assert.True(saved.Enabled);
        Assert.Equal(img.Id, saved.MediaId);
        Assert.Equal($"/api/public/media/{img.Id}", saved.ImageUrl);
        Assert.Equal(new[] { 1, 12 }, saved.Markers.Select(m => m.Table));   // stored in table order

        var map = GuestMap(await TestSupport.NewPublicSeatingController(db).GetInfo(Token, default));
        Assert.NotNull(map);
        Assert.Equal($"/api/public/media/{img.Id}", (string)map!["imageUrl"]!);
        Assert.Equal(670, (int)map["width"]!);
        var twelve = map["markers"]!.AsArray().Single(m => (int)m!["table"]! == 12)!;
        Assert.Equal(0.388, (double)twelve["x"]!, 5);
        Assert.Equal(0.385, (double)twelve["y"]!, 5);
    }

    [Fact]
    public async Task The_guest_map_carries_no_guest_data()
    {
        var (db, inv) = Seed();
        var g = TestSupport.SeedGuest(db, inv.Id, "Rania Haddad", "rania", token: "tok-rania");
        g.Status = GuestRsvpStatus.Accepted;
        db.GuestSeats.Add(new GuestSeat { Id = Guid.NewGuid(), GuestId = g.Id, SeatIndex = 1, TableNumber = 12 });
        db.SaveChanges();
        var img = Image(db, inv.Id);
        await TestSupport.NewClientSeatingController(db, inv.Id)
            .UpdateMap(new UpdateSeatingMapRequest(true, img.Id, Markers((12, .4, .4))), default);

        var map = GuestMap(await TestSupport.NewPublicSeatingController(db).GetInfo(Token, default))!;
        Assert.DoesNotContain("Rania", map.ToJsonString());
        Assert.Equal(new[] { "height", "imageUrl", "markers", "width" },
            map.AsObject().Select(p => p.Key).OrderBy(k => k));
    }

    [Fact]
    public async Task Switching_the_map_off_returns_guests_to_the_plain_table_number()
    {
        var (db, inv) = Seed();
        var img = Image(db, inv.Id);
        var ctrl = TestSupport.NewClientSeatingController(db, inv.Id);
        await ctrl.UpdateMap(new UpdateSeatingMapRequest(true, img.Id, Markers((3, .3, .2))), default);
        await ctrl.UpdateMap(new UpdateSeatingMapRequest(false, img.Id, Markers((3, .3, .2))), default);

        Assert.Null(GuestMap(await TestSupport.NewPublicSeatingController(db).GetInfo(Token, default)));
        // ...while the couple keeps their image and markers for later.
        var plan = TestSupport.Body<SeatingPlanDto>(await ctrl.GetPlan(default));
        Assert.Equal(img.Id, plan.Map!.MediaId);
        Assert.Single(plan.Map.Markers);
    }

    [Fact]
    public async Task A_deleted_image_quietly_falls_back_to_the_plain_table_number()
    {
        var (db, inv) = Seed();
        var img = Image(db, inv.Id);
        await TestSupport.NewClientSeatingController(db, inv.Id)
            .UpdateMap(new UpdateSeatingMapRequest(true, img.Id, Markers((3, .3, .2))), default);

        db.UserMedia.Remove(img);
        db.SaveChanges();

        Assert.Null(GuestMap(await TestSupport.NewPublicSeatingController(db).GetInfo(Token, default)));
    }

    // ── What the couple cannot save ─────────────────────────

    [Fact]
    public async Task The_map_cannot_be_switched_on_without_an_image()
    {
        var (db, inv) = Seed();
        Assert.IsType<BadRequestObjectResult>(await TestSupport.NewClientSeatingController(db, inv.Id)
            .UpdateMap(new UpdateSeatingMapRequest(true, null, []), default));
    }

    [Fact]
    public async Task Another_couples_image_cannot_be_used()
    {
        var (db, inv) = Seed();
        var other = TestSupport.SeedInvitation(db, slug: "someone-else");
        var theirs = Image(db, other.Id);
        Assert.IsType<BadRequestObjectResult>(await TestSupport.NewClientSeatingController(db, inv.Id)
            .UpdateMap(new UpdateSeatingMapRequest(true, theirs.Id, []), default));
    }

    [Theory]
    [InlineData("image/gif", MediaKind.Image)]
    [InlineData("video/mp4", MediaKind.Video)]
    public async Task Only_jpg_png_or_webp_images_are_accepted_as_the_plan(string type, MediaKind kind)
    {
        var (db, inv) = Seed();
        var file = Image(db, inv.Id, type, kind);
        Assert.IsType<BadRequestObjectResult>(await TestSupport.NewClientSeatingController(db, inv.Id)
            .UpdateMap(new UpdateSeatingMapRequest(true, file.Id, []), default));
    }

    [Theory]
    [InlineData(0, .5, .5)]    // no table 0
    [InlineData(45, .5, .5)]   // only 44 tables
    [InlineData(5, -.01, .5)]  // off the picture
    [InlineData(5, .5, 1.2)]
    [InlineData(5, double.NaN, .5)]
    public async Task A_marker_must_be_a_real_table_on_the_picture(int table, double x, double y)
    {
        var (db, inv) = Seed();
        var img = Image(db, inv.Id);
        Assert.IsType<BadRequestObjectResult>(await TestSupport.NewClientSeatingController(db, inv.Id)
            .UpdateMap(new UpdateSeatingMapRequest(true, img.Id, Markers((table, x, y))), default));
    }

    [Fact]
    public async Task A_table_can_be_placed_only_once()
    {
        var (db, inv) = Seed();
        var img = Image(db, inv.Id);
        Assert.IsType<BadRequestObjectResult>(await TestSupport.NewClientSeatingController(db, inv.Id)
            .UpdateMap(new UpdateSeatingMapRequest(true, img.Id, Markers((7, .1, .1), (7, .2, .2))), default));
    }

    [Fact]
    public async Task The_map_needs_seating_to_be_enabled()
    {
        var (db, inv) = Seed();
        inv.SeatingEnabled = false;
        db.SaveChanges();
        Assert.IsType<ForbidResult>(await TestSupport.NewClientSeatingController(db, inv.Id)
            .UpdateMap(new UpdateSeatingMapRequest(false, null, []), default));
    }

    // ── Staying in step with the table count ────────────────

    [Fact]
    public async Task Removing_tables_removes_their_markers_too()
    {
        var (db, inv) = Seed(tables: 44);
        var img = Image(db, inv.Id);
        var ctrl = TestSupport.NewClientSeatingController(db, inv.Id);
        await ctrl.UpdateMap(new UpdateSeatingMapRequest(true, img.Id, Markers((10, .1, .1), (40, .4, .4), (44, .9, .9))), default);

        await ctrl.UpdateSettings(new UpdateSeatingSettingsRequest(30), default);

        var plan = TestSupport.Body<SeatingPlanDto>(await ctrl.GetPlan(default));
        Assert.Equal(new[] { 10 }, plan.Map!.Markers.Select(m => m.Table));
    }
}
