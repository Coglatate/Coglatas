using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Coglatas.Infrastructure.Persistence.Migrations
{
    public partial class AddInactiveSurveyFeedbackExportCompletion : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "ExecutionCompletedClaimToken", table: "survey_feedback_export_requests",
                type: "uuid", nullable: true);
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "ExecutionCompletedAtUtc", table: "survey_feedback_export_requests",
                type: "timestamp with time zone", nullable: true);
            migrationBuilder.DropCheckConstraint(
                name: "ck_survey_feedback_export_requests_execution", table: "survey_feedback_export_requests");
            migrationBuilder.AddCheckConstraint(
                name: "ck_survey_feedback_export_requests_execution", table: "survey_feedback_export_requests",
                sql: "(\n    \"ExecutionState\" IS NULL AND \"ExecutionVersionNo\" IS NULL AND \"ExecutionAttemptCount\" IS NULL\n    AND \"ExecutionClaimToken\" IS NULL AND \"ExecutionClaimExpiresAtUtc\" IS NULL\n    AND \"ExecutionLastTransitionAtUtc\" IS NULL AND \"ExecutionCompletedClaimToken\" IS NULL\n    AND \"ExecutionCompletedAtUtc\" IS NULL\n) OR (\n    \"ExecutionState\" IS NOT NULL AND \"ExecutionState\" IN (0, 1, 2, 3, 4, 5, 6)\n    AND \"ExecutionVersionNo\" IS NOT NULL AND \"ExecutionVersionNo\" > 0\n    AND \"ExecutionAttemptCount\" IS NOT NULL AND \"ExecutionAttemptCount\" >= 0\n    AND \"ExecutionAttemptCount\" <= \"ExecutionVersionNo\" - 1\n    AND \"ExecutionLastTransitionAtUtc\" IS NOT NULL\n    AND ((\"ExecutionState\" = 6 AND \"ExecutionLastTransitionAtUtc\" >= \"ExpiresAtUtc\")\n        OR (\"ExecutionState\" <> 6 AND \"ExecutionLastTransitionAtUtc\" < \"ExpiresAtUtc\"))\n    AND (\n        (\"ExecutionCompletedClaimToken\" IS NULL AND \"ExecutionCompletedAtUtc\" IS NULL\n            AND \"ExecutionState\" IN (0, 1, 3, 4, 5, 6)\n            AND ((\"ExecutionState\" = 1 AND \"ExecutionAttemptCount\" > 0\n                AND \"ExecutionClaimToken\" IS NOT NULL\n                AND \"ExecutionClaimToken\" <> '00000000-0000-0000-0000-000000000000'::uuid\n                AND \"ExecutionClaimExpiresAtUtc\" IS NOT NULL\n                AND \"ExecutionClaimExpiresAtUtc\" > \"ExecutionLastTransitionAtUtc\"\n                AND \"ExecutionClaimExpiresAtUtc\" <= \"ExpiresAtUtc\")\n                OR (\"ExecutionState\" <> 1 AND \"ExecutionClaimToken\" IS NULL\n                    AND \"ExecutionClaimExpiresAtUtc\" IS NULL))\n            AND (\"ExecutionState\" = 0 OR \"ExecutionVersionNo\" > 1)\n            AND (\"ExecutionState\" <> 0 OR \"ExecutionAttemptCount\" > 0 OR \"ExecutionVersionNo\" = 1)\n            AND (\"ExecutionState\" <> 3 OR \"ExecutionAttemptCount\" > 0))\n        OR (\"ExecutionCompletedClaimToken\" IS NOT NULL AND \"ExecutionCompletedAtUtc\" IS NOT NULL\n            AND \"ExecutionCompletedClaimToken\" <> '00000000-0000-0000-0000-000000000000'::uuid\n            AND \"ExecutionState\" IN (2, 5, 6) AND \"ExecutionAttemptCount\" > 0\n            AND \"ExecutionClaimToken\" IS NULL AND \"ExecutionClaimExpiresAtUtc\" IS NULL\n            AND \"ExecutionCompletedAtUtc\" < \"ExpiresAtUtc\"\n            AND \"ExecutionCompletedAtUtc\" <= \"ExecutionLastTransitionAtUtc\"\n            AND ((\"ExecutionState\" = 2 AND \"ExecutionCompletedAtUtc\" = \"ExecutionLastTransitionAtUtc\"\n                    AND \"ExecutionVersionNo\" >= \"ExecutionAttemptCount\"::bigint + 2)\n                OR (\"ExecutionState\" IN (5, 6)\n                    AND \"ExecutionVersionNo\" >= \"ExecutionAttemptCount\"::bigint + 3)))\n    )\n)");

            // A completed claim retains its immutable manifest through terminal
            // states. Pending/older reservations are not subject to this guard.
            migrationBuilder.Sql("""
                CREATE FUNCTION public.guard_aq_export_completion() RETURNS trigger
                LANGUAGE plpgsql AS $$
                DECLARE
                    artifact_count integer;
                BEGIN
                    IF TG_OP = 'INSERT' THEN
                        IF NEW."ExecutionCompletedClaimToken" IS NOT NULL THEN
                            RAISE EXCEPTION 'AQ export completion requires an existing claim' USING ERRCODE = '23514';
                        END IF;
                        RETURN NEW;
                    END IF;

                    IF NEW."ExecutionCompletedClaimToken" IS NOT NULL OR OLD."ExecutionCompletedClaimToken" IS NOT NULL THEN
                        IF ROW(NEW."Id", NEW."TenantId", NEW."RequesterId", NEW."PresentationId", NEW."Mode",
                            NEW."ColumnsJson", NEW."SourceDigest", NEW."ExpiresAtUtc", NEW."ReceiptRequestId") IS DISTINCT FROM
                            ROW(OLD."Id", OLD."TenantId", OLD."RequesterId", OLD."PresentationId", OLD."Mode",
                            OLD."ColumnsJson", OLD."SourceDigest", OLD."ExpiresAtUtc", OLD."ReceiptRequestId") THEN
                            RAISE EXCEPTION 'AQ export completion identity is immutable' USING ERRCODE = '23514';
                        END IF;
                    END IF;
                    IF OLD."ExecutionCompletedClaimToken" IS NOT NULL THEN
                        IF NEW."ExecutionCompletedClaimToken" IS DISTINCT FROM OLD."ExecutionCompletedClaimToken"
                            OR NEW."ExecutionCompletedAtUtc" IS DISTINCT FROM OLD."ExecutionCompletedAtUtc"
                            OR NEW."ExecutionAttemptCount" IS DISTINCT FROM OLD."ExecutionAttemptCount"
                            OR (NEW."ExecutionState" = OLD."ExecutionState" AND
                                (NEW."ExecutionVersionNo" IS DISTINCT FROM OLD."ExecutionVersionNo"
                                    OR NEW."ExecutionLastTransitionAtUtc" IS DISTINCT FROM OLD."ExecutionLastTransitionAtUtc")) THEN
                            RAISE EXCEPTION 'AQ export completion metadata is immutable' USING ERRCODE = '23514';
                        END IF;
                        IF NEW."ExecutionState" IS DISTINCT FROM OLD."ExecutionState" AND
                            (OLD."ExecutionState" = 2 AND NEW."ExecutionState" IN (5, 6)
                                AND NEW."ExecutionVersionNo" = OLD."ExecutionVersionNo" + 1
                                AND NEW."ExecutionLastTransitionAtUtc" >= OLD."ExecutionLastTransitionAtUtc") IS NOT TRUE THEN
                            RAISE EXCEPTION 'AQ export completion cannot be revived' USING ERRCODE = '23514';
                        END IF;
                    ELSIF NEW."ExecutionCompletedClaimToken" IS NOT NULL THEN
                        IF (OLD."ExecutionState" = 1 AND NEW."ExecutionState" = 2
                            AND NEW."ExecutionCompletedClaimToken" = OLD."ExecutionClaimToken"
                            AND NEW."ExecutionCompletedAtUtc" >= OLD."ExecutionLastTransitionAtUtc"
                            AND NEW."ExecutionCompletedAtUtc" < OLD."ExecutionClaimExpiresAtUtc"
                            AND NEW."ExecutionCompletedAtUtc" < OLD."ExpiresAtUtc"
                            AND NEW."ExecutionVersionNo" = OLD."ExecutionVersionNo" + 1
                            AND NEW."ExecutionAttemptCount" = OLD."ExecutionAttemptCount") IS NOT TRUE THEN
                            RAISE EXCEPTION 'AQ export completion requires the current live claim' USING ERRCODE = '23514';
                        END IF;

                        PERFORM 1 FROM public.survey_feedback_export_artifact_reservations artifact
                            WHERE artifact."TenantId" = NEW."TenantId" AND artifact."RequesterId" = NEW."RequesterId"
                                AND artifact."ExportRequestId" = NEW."Id"
                                AND artifact."ClaimToken" = NEW."ExecutionCompletedClaimToken"
                            FOR SHARE;
                        SELECT count(*) INTO artifact_count
                            FROM public.survey_feedback_export_artifact_reservations artifact
                            WHERE artifact."TenantId" = NEW."TenantId" AND artifact."RequesterId" = NEW."RequesterId"
                                AND artifact."ExportRequestId" = NEW."Id"
                                AND artifact."ClaimToken" = NEW."ExecutionCompletedClaimToken"
                                AND artifact."SourceDigest" = NEW."SourceDigest"
                                AND artifact."ReservedAtUtc" <= NEW."ExecutionCompletedAtUtc";
                        IF artifact_count <> 4 THEN
                            RAISE EXCEPTION 'AQ export completion requires four matching reservations' USING ERRCODE = '23514';
                        END IF;
                    END IF;
                    RETURN NEW;
                END;
                $$;
                CREATE TRIGGER trg_aq_export_completion
                    BEFORE INSERT OR UPDATE ON public.survey_feedback_export_requests
                    FOR EACH ROW EXECUTE FUNCTION public.guard_aq_export_completion();

                CREATE FUNCTION public.guard_aq_completed_export_reservation() RETURNS trigger
                LANGUAGE plpgsql AS $$
                DECLARE
                    completed_claim uuid;
                BEGIN
                    -- Callers must lock the request before updating/deleting a
                    -- reservation. This row trigger cannot repair opposite lock
                    -- ordering; a conflicting maintenance write can deadlock and
                    -- fail closed instead of changing a completed artifact.
                    SELECT request."ExecutionCompletedClaimToken" INTO completed_claim
                        FROM public.survey_feedback_export_requests request
                        WHERE request."Id" = OLD."ExportRequestId" AND request."TenantId" = OLD."TenantId"
                            AND request."RequesterId" = OLD."RequesterId"
                        FOR UPDATE;
                    IF completed_claim = OLD."ClaimToken" AND (TG_OP = 'DELETE' OR NEW IS DISTINCT FROM OLD) THEN
                        RAISE EXCEPTION 'AQ completed export reservations are immutable' USING ERRCODE = '23514';
                    END IF;
                    IF TG_OP = 'DELETE' THEN
                        RETURN OLD;
                    END IF;
                    RETURN NEW;
                END;
                $$;
                CREATE TRIGGER trg_aq_completed_export_reservation
                    BEFORE UPDATE OR DELETE ON public.survey_feedback_export_artifact_reservations
                    FOR EACH ROW EXECUTE FUNCTION public.guard_aq_completed_export_reservation();
                """);
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                LOCK TABLE public.survey_feedback_export_requests,
                    public.survey_feedback_export_artifact_reservations IN ACCESS EXCLUSIVE MODE;
                DO $$
                BEGIN
                    IF EXISTS (SELECT 1 FROM public.survey_feedback_export_requests
                        WHERE "ExecutionCompletedClaimToken" IS NOT NULL OR "ExecutionCompletedAtUtc" IS NOT NULL) THEN
                        RAISE EXCEPTION 'Cannot remove recorded AQ export completion metadata' USING ERRCODE = '23514';
                    END IF;
                END;
                $$;
                DROP TRIGGER trg_aq_completed_export_reservation ON public.survey_feedback_export_artifact_reservations;
                DROP FUNCTION public.guard_aq_completed_export_reservation();
                DROP TRIGGER trg_aq_export_completion ON public.survey_feedback_export_requests;
                DROP FUNCTION public.guard_aq_export_completion();
                """);
            migrationBuilder.DropCheckConstraint(
                name: "ck_survey_feedback_export_requests_execution", table: "survey_feedback_export_requests");
            migrationBuilder.DropColumn(name: "ExecutionCompletedClaimToken", table: "survey_feedback_export_requests");
            migrationBuilder.DropColumn(name: "ExecutionCompletedAtUtc", table: "survey_feedback_export_requests");
            migrationBuilder.AddCheckConstraint(
                name: "ck_survey_feedback_export_requests_execution", table: "survey_feedback_export_requests",
                sql: "( \"ExecutionState\" IS NULL AND \"ExecutionVersionNo\" IS NULL AND \"ExecutionAttemptCount\" IS NULL AND \"ExecutionClaimToken\" IS NULL AND \"ExecutionClaimExpiresAtUtc\" IS NULL AND \"ExecutionLastTransitionAtUtc\" IS NULL ) OR ( \"ExecutionState\" IS NOT NULL AND \"ExecutionState\" IN (0, 1, 3, 4, 5, 6) AND \"ExecutionVersionNo\" IS NOT NULL AND \"ExecutionVersionNo\" > 0 AND \"ExecutionAttemptCount\" IS NOT NULL AND \"ExecutionAttemptCount\" >= 0 AND \"ExecutionAttemptCount\" <= \"ExecutionVersionNo\" - 1 AND \"ExecutionLastTransitionAtUtc\" IS NOT NULL AND ((\"ExecutionState\" = 6 AND \"ExecutionLastTransitionAtUtc\" >= \"ExpiresAtUtc\") OR (\"ExecutionState\" <> 6 AND \"ExecutionLastTransitionAtUtc\" < \"ExpiresAtUtc\")) AND ((\"ExecutionState\" = 1 AND \"ExecutionAttemptCount\" > 0 AND \"ExecutionClaimToken\" IS NOT NULL AND \"ExecutionClaimToken\" <> '00000000-0000-0000-0000-000000000000'::uuid AND \"ExecutionClaimExpiresAtUtc\" IS NOT NULL AND \"ExecutionClaimExpiresAtUtc\" > \"ExecutionLastTransitionAtUtc\" AND \"ExecutionClaimExpiresAtUtc\" <= \"ExpiresAtUtc\") OR (\"ExecutionState\" <> 1 AND \"ExecutionClaimToken\" IS NULL AND \"ExecutionClaimExpiresAtUtc\" IS NULL)) AND (\"ExecutionState\" = 0 OR \"ExecutionVersionNo\" > 1) AND (\"ExecutionState\" <> 0 OR \"ExecutionAttemptCount\" > 0 OR \"ExecutionVersionNo\" = 1) AND (\"ExecutionState\" <> 3 OR \"ExecutionAttemptCount\" > 0) )");
        }
    }
}
