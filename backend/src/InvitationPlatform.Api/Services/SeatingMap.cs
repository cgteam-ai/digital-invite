using System.Text.Json;
using InvitationPlatform.Api.Dtos;
using InvitationPlatform.Api.Services.Media;
using InvitationPlatform.Domain.Entities;
using InvitationPlatform.Domain.Enums;
using InvitationPlatform.Infrastructure.Data;
using Microsoft.EntityFrameworkCore;

namespace InvitationPlatform.Api.Services;

/// <summary>
/// The interactive seating map: an uploaded picture of the venue's table layout with a marker on
/// each table. Markers live on the invitation as JSON (<see cref="Invitation.SeatingMapMarkers"/>),
/// positioned as fractions of the image so they stay on their table at any display size, and keyed
/// by the same table numbers (1..TableCount) that seat assignments use.
/// </summary>
public static class SeatingMap
{
    /// <summary>Upper bound on markers, matching the largest table count allowed.</summary>
    public const int MaxMarkers = 500;

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>The stored markers. A malformed value reads as "no markers" rather than failing.</summary>
    public static List<SeatingMarkerDto> ReadMarkers(Invitation inv)
    {
        if (string.IsNullOrWhiteSpace(inv.SeatingMapMarkers)) return [];
        try { return JsonSerializer.Deserialize<List<SeatingMarkerDto>>(inv.SeatingMapMarkers, Json) ?? []; }
        catch (JsonException) { return []; }
    }

    public static void WriteMarkers(Invitation inv, IEnumerable<SeatingMarkerDto> markers) =>
        inv.SeatingMapMarkers = JsonSerializer.Serialize(markers.OrderBy(m => m.Table).ToList(), Json);

    /// <summary>
    /// Checks markers before saving: each table exists (1..tableCount), none appears twice, and
    /// each sits on the picture. Returns an error message, or null with the cleaned list (positions
    /// rounded to 5 decimals, about a tenth of a pixel) in <paramref name="clean"/>.
    /// </summary>
    public static string? Validate(List<SeatingMarkerDto>? markers, int tableCount, out List<SeatingMarkerDto> clean)
    {
        clean = [];
        if (markers is { Count: > MaxMarkers }) return $"At most {MaxMarkers} tables can be placed.";
        var seen = new HashSet<int>();
        foreach (var m in markers ?? [])
        {
            if (m.Table < 1 || m.Table > tableCount)
                return tableCount == 0
                    ? "Set the number of tables before placing them on the map."
                    : $"Table {m.Table} does not exist. Tables are 1 to {tableCount}.";
            if (!seen.Add(m.Table))
                return $"Table {m.Table} is placed twice on the map.";
            if (!double.IsFinite(m.X) || !double.IsFinite(m.Y) || m.X < 0 || m.X > 1 || m.Y < 0 || m.Y > 1)
                return $"Table {m.Table} is placed outside the picture.";
            clean.Add(new SeatingMarkerDto(m.Table, Math.Round(m.X, 5), Math.Round(m.Y, 5)));
        }
        return null;
    }

    /// <summary>
    /// Removes markers for tables that no longer exist once the table count is lowered, in step
    /// with seats being unseated from those tables. Returns how many were removed.
    /// </summary>
    public static int TrimToTableCount(Invitation inv, int tableCount)
    {
        var markers = ReadMarkers(inv);
        var kept = markers.Where(m => m.Table >= 1 && m.Table <= tableCount).ToList();
        if (kept.Count == markers.Count) return 0;
        WriteMarkers(inv, kept);
        return markers.Count - kept.Count;
    }

    /// <summary>The map as the couple edits it.</summary>
    public static async Task<SeatingMapDto> ForOwnerAsync(AppDbContext db, Invitation inv, CancellationToken ct)
    {
        var media = await ImageOf(db, inv, ct);
        return new SeatingMapDto(
            inv.SeatingMapEnabled, media?.Id,
            media is null ? null : MediaService.UrlFor(media.Id),
            media?.Width, media?.Height, ReadMarkers(inv));
    }

    /// <summary>
    /// The map as a guest receives it, or null whenever guests should get the plain table-number
    /// experience: the map is off, there is no image, or the image has gone.
    /// </summary>
    public static async Task<PublicSeatingMapDto?> ForGuestAsync(AppDbContext db, Invitation inv, CancellationToken ct)
    {
        if (!inv.SeatingMapEnabled) return null;
        var media = await ImageOf(db, inv, ct);
        if (media is null) return null;
        return new PublicSeatingMapDto(MediaService.UrlFor(media.Id), media.Width, media.Height, ReadMarkers(inv));
    }

    /// <summary>
    /// The image the map points at, only while it is still one of this invitation's own images, so
    /// a map can never show another couple's upload.
    /// </summary>
    public static Task<UserMedia?> ImageOf(AppDbContext db, Invitation inv, CancellationToken ct) =>
        inv.SeatingMapMediaId is null
            ? Task.FromResult<UserMedia?>(null)
            : db.UserMedia.FirstOrDefaultAsync(
                m => m.Id == inv.SeatingMapMediaId && m.InvitationId == inv.Id && m.Kind == MediaKind.Image, ct);

    /// <summary>
    /// Formats a seating plan may use: JPG, PNG and WebP. The media service also accepts GIF, which
    /// is refused here. (Uploads are stored re-encoded as WebP, so this is mostly about GIF.)
    /// </summary>
    public static bool IsAllowedImage(UserMedia m) =>
        m.Kind == MediaKind.Image && !m.ContentType.Equals("image/gif", StringComparison.OrdinalIgnoreCase);
}
