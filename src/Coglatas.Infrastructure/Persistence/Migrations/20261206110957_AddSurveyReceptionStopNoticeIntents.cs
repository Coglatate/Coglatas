using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddSurveyReceptionStopNoticeIntents : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<long>(
                name: "EnrollmentOrdinal",
                table: "survey_reception_notice_subscriptions",
                type: "bigint",
                nullable: false,
                defaultValue: 0L);

            migrationBuilder.AddUniqueConstraint(
                name: "AK_survey_targets_Id_TenantId_EventId",
                table: "survey_targets",
                columns: new[] { "Id", "TenantId", "EventId" });

            migrationBuilder.CreateTable(
                name: "survey_reception_notice_sequences",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    EventId = table.Column<Guid>(type: "uuid", nullable: false),
                    LastEnrollmentOrdinal = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_reception_notice_sequences", x => x.Id);
                    table.CheckConstraint("CK_survey_notice_sequence_nonnegative", " \"LastEnrollmentOrdinal\" >= 0 ");
                    table.ForeignKey(
                        name: "FK_survey_reception_notice_sequences_activity_events_EventId_T~",
                        columns: x => new { x.EventId, x.TenantId },
                        principalTable: "activity_events",
                        principalColumns: new[] { "Id", "TenantId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "survey_reception_stop_notice_intents",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    EventId = table.Column<Guid>(type: "uuid", nullable: false),
                    SurveyTargetId = table.Column<Guid>(type: "uuid", nullable: false),
                    StopRevision = table.Column<long>(type: "bigint", nullable: false),
                    EnrollmentWatermark = table.Column<long>(type: "bigint", nullable: false),
                    RecordedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    LastSubscriptionId = table.Column<Guid>(type: "uuid", nullable: true),
                    ClaimToken = table.Column<Guid>(type: "uuid", nullable: true),
                    ClaimExpiresAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    CompletedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    VersionNo = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_survey_reception_stop_notice_intents", x => x.Id);
                    table.CheckConstraint("CK_survey_notice_intent_claim", "(\"ClaimToken\" IS NULL) = (\"ClaimExpiresAt\" IS NULL)\nAND (\"CompletedAt\" IS NULL OR \"ClaimToken\" IS NULL)");
                    table.CheckConstraint("CK_survey_notice_intent_revision", " \"StopRevision\" > 0 AND \"VersionNo\" > 0 ");
                    table.CheckConstraint("CK_survey_notice_intent_watermark", " \"EnrollmentWatermark\" >= 0 ");
                    table.ForeignKey(
                        name: "FK_survey_reception_stop_notice_intents_survey_targets_SurveyT~",
                        columns: x => new { x.SurveyTargetId, x.TenantId, x.EventId },
                        principalTable: "survey_targets",
                        principalColumns: new[] { "Id", "TenantId", "EventId" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_survey_reception_notice_sequences_TenantId_EventId",
                table: "survey_reception_notice_sequences",
                columns: new[] { "TenantId", "EventId" },
                unique: true);

            migrationBuilder.Sql("""
                WITH ordered AS (
                    SELECT "Id", row_number() OVER (PARTITION BY "TenantId", "EventId" ORDER BY "Id") AS ordinal
                    FROM public.survey_reception_notice_subscriptions
                )
                UPDATE public.survey_reception_notice_subscriptions AS subscription
                SET "EnrollmentOrdinal" = ordered.ordinal
                FROM ordered
                WHERE subscription."Id" = ordered."Id";

                INSERT INTO public.survey_reception_notice_sequences ("Id", "TenantId", "EventId", "LastEnrollmentOrdinal")
                SELECT gen_random_uuid(), "TenantId", "EventId", MAX("EnrollmentOrdinal")
                FROM public.survey_reception_notice_subscriptions
                GROUP BY "TenantId", "EventId";

                CREATE FUNCTION public.assign_survey_reception_notice_enrollment() RETURNS trigger
                LANGUAGE plpgsql
                SECURITY INVOKER
                SET search_path = pg_catalog, public
                AS $$
                BEGIN
                    IF TG_RELID <> 'public.survey_reception_notice_subscriptions'::regclass THEN
                        RAISE EXCEPTION 'Unexpected relation for Event reception notice enrollment' USING ERRCODE = '23514';
                    END IF;

                    IF TG_OP = 'UPDATE' THEN
                        IF NEW."TenantId" <> OLD."TenantId" OR NEW."EventId" <> OLD."EventId" OR NEW."UserId" <> OLD."UserId" THEN
                            RAISE EXCEPTION 'An Event reception notice subscription identity cannot change' USING ERRCODE = '23514';
                        END IF;
                        IF NOT NEW."Enabled" OR OLD."Enabled" THEN
                            NEW."EnrollmentOrdinal" := OLD."EnrollmentOrdinal";
                            RETURN NEW;
                        END IF;
                    END IF;

                    INSERT INTO public.survey_reception_notice_sequences AS event_sequence ("Id", "TenantId", "EventId", "LastEnrollmentOrdinal")
                    VALUES (gen_random_uuid(), NEW."TenantId", NEW."EventId", 1)
                    ON CONFLICT ("TenantId", "EventId") DO UPDATE
                        SET "LastEnrollmentOrdinal" = event_sequence."LastEnrollmentOrdinal" + 1
                    RETURNING "LastEnrollmentOrdinal" INTO NEW."EnrollmentOrdinal";
                    RETURN NEW;
                END;
                $$;

                CREATE TRIGGER survey_reception_notice_subscription_enrollment
                BEFORE INSERT OR UPDATE ON public.survey_reception_notice_subscriptions
                FOR EACH ROW EXECUTE FUNCTION public.assign_survey_reception_notice_enrollment();

                ALTER TABLE public.survey_reception_notice_subscriptions ALTER COLUMN "EnrollmentOrdinal" DROP DEFAULT;
                """);

            migrationBuilder.CreateIndex(
                name: "IX_survey_reception_notice_subscriptions_TenantId_EventId_Id",
                table: "survey_reception_notice_subscriptions",
                columns: new[] { "TenantId", "EventId", "Id" },
                filter: " \"Enabled\" ");

            migrationBuilder.CreateIndex(
                name: "UX_survey_notice_event_enrollment_ordinal",
                table: "survey_reception_notice_subscriptions",
                columns: new[] { "TenantId", "EventId", "EnrollmentOrdinal" },
                unique: true);

            migrationBuilder.AddCheckConstraint(
                name: "CK_survey_notice_subscription_ordinal",
                table: "survey_reception_notice_subscriptions",
                sql: " \"EnrollmentOrdinal\" > 0 ");

            migrationBuilder.CreateIndex(
                name: "IX_survey_reception_notice_sequences_EventId_TenantId",
                table: "survey_reception_notice_sequences",
                columns: new[] { "EventId", "TenantId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_reception_notice_sequences_TenantId",
                table: "survey_reception_notice_sequences",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_survey_reception_stop_notice_intents_SurveyTargetId_TenantI~",
                table: "survey_reception_stop_notice_intents",
                columns: new[] { "SurveyTargetId", "TenantId", "EventId" });

            migrationBuilder.CreateIndex(
                name: "IX_survey_reception_stop_notice_intents_TenantId",
                table: "survey_reception_stop_notice_intents",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_survey_reception_stop_notice_intents_TenantId_Id",
                table: "survey_reception_stop_notice_intents",
                columns: new[] { "TenantId", "Id" },
                filter: " \"CompletedAt\" IS NULL ");

            migrationBuilder.CreateIndex(
                name: "IX_survey_reception_stop_notice_intents_TenantId_SurveyTargetI~",
                table: "survey_reception_stop_notice_intents",
                columns: new[] { "TenantId", "SurveyTargetId", "StopRevision" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE public.survey_reception_stop_notice_intents IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM public.survey_reception_stop_notice_intents) THEN
                        RAISE EXCEPTION 'Cannot remove the AQ reception stop notice ledger while it contains recorded stops'
                            USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                DROP TRIGGER survey_reception_notice_subscription_enrollment ON public.survey_reception_notice_subscriptions;
                DROP FUNCTION public.assign_survey_reception_notice_enrollment();
                """);

            migrationBuilder.DropTable(
                name: "survey_reception_notice_sequences");

            migrationBuilder.DropTable(
                name: "survey_reception_stop_notice_intents");

            migrationBuilder.DropUniqueConstraint(
                name: "AK_survey_targets_Id_TenantId_EventId",
                table: "survey_targets");

            migrationBuilder.DropIndex(
                name: "IX_survey_reception_notice_subscriptions_TenantId_EventId_Id",
                table: "survey_reception_notice_subscriptions");

            migrationBuilder.DropIndex(
                name: "UX_survey_notice_event_enrollment_ordinal",
                table: "survey_reception_notice_subscriptions");

            migrationBuilder.DropCheckConstraint(
                name: "CK_survey_notice_subscription_ordinal",
                table: "survey_reception_notice_subscriptions");

            migrationBuilder.DropColumn(
                name: "EnrollmentOrdinal",
                table: "survey_reception_notice_subscriptions");
        }
    }
}
