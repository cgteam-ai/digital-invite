using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace InvitationPlatform.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class UniqueGuestSlug : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_guests_slug",
                table: "guests");

            // Uniqueness was only enforced by application code until now, so a race may already
            // have produced duplicates, which would make the unique index fail to build. Keep the
            // oldest holder of each slug (the link most likely to have been shared) and give every
            // later duplicate a short, stable suffix derived from its id. Their old link was already
            // ambiguous — it could open the other guest's invitation — so it gains nothing by staying.
            migrationBuilder.Sql("""
                UPDATE guests g
                SET slug = g.slug || '-' || substr(md5(g.id::text), 1, 6),
                    updated_at = now()
                FROM (
                    SELECT id, row_number() OVER (PARTITION BY slug ORDER BY created_at, id) AS rn
                    FROM guests
                    WHERE slug <> ''
                ) d
                WHERE g.id = d.id AND d.rn > 1;
                """);

            migrationBuilder.CreateIndex(
                name: "IX_guests_slug",
                table: "guests",
                column: "slug",
                unique: true,
                filter: "slug <> ''");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_guests_slug",
                table: "guests");

            migrationBuilder.CreateIndex(
                name: "IX_guests_slug",
                table: "guests",
                column: "slug");
        }
    }
}
