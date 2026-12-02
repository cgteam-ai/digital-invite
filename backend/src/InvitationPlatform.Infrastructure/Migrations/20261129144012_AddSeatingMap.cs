using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace InvitationPlatform.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class AddSeatingMap : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "seating_map_enabled",
                table: "invitations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<string>(
                name: "seating_map_markers",
                table: "invitations",
                type: "jsonb",
                nullable: false,
                defaultValueSql: "'[]'::jsonb");

            migrationBuilder.AddColumn<Guid>(
                name: "seating_map_media_id",
                table: "invitations",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_invitations_seating_map_media_id",
                table: "invitations",
                column: "seating_map_media_id");

            migrationBuilder.AddForeignKey(
                name: "FK_invitations_user_media_seating_map_media_id",
                table: "invitations",
                column: "seating_map_media_id",
                principalTable: "user_media",
                principalColumn: "id",
                onDelete: ReferentialAction.SetNull);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_invitations_user_media_seating_map_media_id",
                table: "invitations");

            migrationBuilder.DropIndex(
                name: "IX_invitations_seating_map_media_id",
                table: "invitations");

            migrationBuilder.DropColumn(
                name: "seating_map_enabled",
                table: "invitations");

            migrationBuilder.DropColumn(
                name: "seating_map_markers",
                table: "invitations");

            migrationBuilder.DropColumn(
                name: "seating_map_media_id",
                table: "invitations");
        }
    }
}
