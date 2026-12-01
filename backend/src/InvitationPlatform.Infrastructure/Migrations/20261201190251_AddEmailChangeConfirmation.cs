using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace InvitationPlatform.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class AddEmailChangeConfirmation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "email_change_expires_at",
                table: "client_accounts",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "email_change_token_hash",
                table: "client_accounts",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "pending_email",
                table: "client_accounts",
                type: "character varying(256)",
                maxLength: 256,
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "email_change_expires_at",
                table: "admin_accounts",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "email_change_token_hash",
                table: "admin_accounts",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "pending_email",
                table: "admin_accounts",
                type: "character varying(256)",
                maxLength: 256,
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_client_accounts_email_change_token_hash",
                table: "client_accounts",
                column: "email_change_token_hash",
                unique: true,
                filter: "email_change_token_hash IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_admin_accounts_email_change_token_hash",
                table: "admin_accounts",
                column: "email_change_token_hash",
                unique: true,
                filter: "email_change_token_hash IS NOT NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_client_accounts_email_change_token_hash",
                table: "client_accounts");

            migrationBuilder.DropIndex(
                name: "IX_admin_accounts_email_change_token_hash",
                table: "admin_accounts");

            migrationBuilder.DropColumn(
                name: "email_change_expires_at",
                table: "client_accounts");

            migrationBuilder.DropColumn(
                name: "email_change_token_hash",
                table: "client_accounts");

            migrationBuilder.DropColumn(
                name: "pending_email",
                table: "client_accounts");

            migrationBuilder.DropColumn(
                name: "email_change_expires_at",
                table: "admin_accounts");

            migrationBuilder.DropColumn(
                name: "email_change_token_hash",
                table: "admin_accounts");

            migrationBuilder.DropColumn(
                name: "pending_email",
                table: "admin_accounts");
        }
    }
}
