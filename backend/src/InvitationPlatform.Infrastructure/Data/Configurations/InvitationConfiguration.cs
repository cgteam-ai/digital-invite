using InvitationPlatform.Domain.Entities;
using InvitationPlatform.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace InvitationPlatform.Infrastructure.Data.Configurations;

public class InvitationConfiguration : IEntityTypeConfiguration<Invitation>
{
    public void Configure(EntityTypeBuilder<Invitation> b)
    {
        b.ToTable("invitations");
        b.HasKey(e => e.Id);
        b.Property(e => e.Id).HasColumnName("id").HasDefaultValueSql("gen_random_uuid()");
        b.Property(e => e.CreatedBy).HasColumnName("created_by");
        b.Property(e => e.TemplateId).HasColumnName("template_id");
        b.Property(e => e.Slug).HasColumnName("slug").HasMaxLength(256).IsRequired();
        b.Property(e => e.Title).HasColumnName("title").HasMaxLength(512).IsRequired();
        b.Property(e => e.Status).HasColumnName("status")
         .HasConversion<string>()
         .HasDefaultValue(InvitationStatus.Draft);
        b.Property(e => e.PublicToken).HasColumnName("public_token").HasMaxLength(128).IsRequired();
        b.Property(e => e.PasswordHash).HasColumnName("password_hash");
        b.Property(e => e.EventType).HasColumnName("event_type").HasMaxLength(128);
        b.Property(e => e.EventDate).HasColumnName("event_date");
        b.Property(e => e.MaxAttendees).HasColumnName("max_attendees").HasDefaultValue(10);
        b.Property(e => e.SeatingEnabled).HasColumnName("seating_enabled").HasDefaultValue(false);
        b.Property(e => e.TableCount).HasColumnName("table_count").HasDefaultValue(0);
        // Defaults to '' rather than null so existing rows need no backfill; a token is minted
        // lazily the first time the couple opens the seating tab.
        b.Property(e => e.SeatingToken).HasColumnName("seating_token").HasMaxLength(128)
         .IsRequired().HasDefaultValue("");
        // Interactive seating map. The defaults leave every existing invitation exactly as it
        // was: map off, no image, no markers.
        b.Property(e => e.SeatingMapEnabled).HasColumnName("seating_map_enabled").HasDefaultValue(false);
        b.Property(e => e.SeatingMapMediaId).HasColumnName("seating_map_media_id");
        b.Property(e => e.SeatingMapMarkers).HasColumnName("seating_map_markers")
         .HasColumnType("jsonb").IsRequired().HasDefaultValueSql("'[]'::jsonb");
        b.Property(e => e.CreatedAt).HasColumnName("created_at").HasDefaultValueSql("now()");
        b.Property(e => e.UpdatedAt).HasColumnName("updated_at").HasDefaultValueSql("now()");
        b.Property(e => e.PublishedAt).HasColumnName("published_at");
        // Also a concurrency token: EF adds "AND content_version = <read value>" to the UPDATE, so
        // two saves arriving in the same instant cannot both pass the version check.
        b.Property(e => e.ContentVersion).HasColumnName("content_version").HasDefaultValue(0).IsConcurrencyToken();

        b.HasIndex(e => e.Slug).IsUnique();
        b.HasIndex(e => e.PublicToken).IsUnique();
        // PARTIAL unique index. A plain UNIQUE would collide on the '' default that every
        // existing row carries — the same trap that forced guests.slug to settle for a
        // non-unique index plus app-level checks. Excluding '' gives database-enforced
        // uniqueness for the tokens that exist, with no backfill migration.
        b.HasIndex(e => e.SeatingToken).IsUnique().HasFilter("seating_token <> ''");
        b.HasIndex(e => e.Status);
        b.HasIndex(e => e.EventDate);

        b.HasOne(e => e.CreatedByAdmin)
         .WithMany(a => a.Invitations)
         .HasForeignKey(e => e.CreatedBy)
         .OnDelete(DeleteBehavior.Restrict);

        b.HasOne(e => e.Template)
         .WithMany(t => t.Invitations)
         .HasForeignKey(e => e.TemplateId)
         .OnDelete(DeleteBehavior.SetNull);

        // The seating plan image. Deleting that upload clears the reference (guests then simply
        // get the plain table number again) instead of failing the delete.
        b.HasOne<UserMedia>()
         .WithMany()
         .HasForeignKey(e => e.SeatingMapMediaId)
         .OnDelete(DeleteBehavior.SetNull);
    }
}
