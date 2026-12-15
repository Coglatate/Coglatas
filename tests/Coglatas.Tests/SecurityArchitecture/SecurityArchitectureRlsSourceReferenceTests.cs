using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Coglatas.Tests.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Coglatas.Tests.SecurityArchitecture;

/// <summary>Independent freshly migrated native source inputs; no operation receipt supplies expected identities.</summary>
public sealed class SecurityArchitectureRlsSourceReferenceTests
{
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, WriteIndented = true };

    [PostgreSqlFact]
    public async Task FreshMigratedCatalogueIndependentlyBindsEveryNativeSourceAndUnavailableDirectOperation()
    {
        await SecurityArchitectureRlsRelationCatalogue.WithHistoricalDatabaseAsync(PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            var historical = await SecurityArchitectureRlsRelationCatalogue.AssertMigratedAsync(database);
            Assert.Equal(SecurityArchitectureRlsRelationCatalogue.HistoricalVersion, historical.Version);
            Assert.Equal(114, historical.Relations.Count);
            Assert.Equal(0L, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname='public' AND c.relkind IN ('r','p') AND (c.relrowsecurity OR c.relforcerowsecurity)
                """));
            var tables = new List<object>();
            var blockedDirectOperations = 0;
            var sourceGuardedProbeCount = 0;
            var sourceOperationDispositionCount = 0;
            foreach (var relation in historical.Relations)
            {
                var name = relation.Name;
                var native = await SecurityArchitectureRlsSchemaIdentity.CaptureAsync(database, name);
                AssertNativeIdentity(native, name);
                var unavailable = await SecurityArchitectureRlsUnavailableOperations.BindAsync(name, native);
                foreach (var disposition in unavailable)
                {
                    Assert.Contains(disposition.Operation, new[] { "UPDATE", "DELETE" });
                    Assert.Equal(SecurityArchitectureRlsUnavailableOperations.Reason(name, disposition.Operation), disposition.ReasonCode);
                    Assert.Equal("SOURCE_BLOCKED_DIRECT_MUTATION", disposition.Classification);
                    Assert.NotEmpty(disposition.Sources);
                    foreach (var source in disposition.Sources)
                    {
                        Assert.Matches("^src/Coglatas.Infrastructure/Persistence/Migrations/[0-9]{14}_[A-Za-z0-9_]+\\.cs$", source.Path);
                        Assert.Matches("^[a-f0-9]{64}$", source.Digest);
                    }
                    Assert.True((disposition.Guard is null) != (disposition.Constraint is null));
                    if (disposition.Guard is not null) Assert.Contains(disposition.Guard, native.Guards);
                    if (disposition.Constraint is not null) Assert.Contains(disposition.Constraint, native.Constraints);
                    if (disposition.AlternateLifecycle is not null) Assert.Matches("^[A-Za-z][A-Za-z0-9]+$", disposition.AlternateLifecycle);
                }
                blockedDirectOperations += unavailable.Count;
                var guarded = await SecurityArchitectureRlsGuardedProbes.BindAsync(name, native);
                sourceGuardedProbeCount += guarded.Count;
                var operationDispositions = SecurityArchitectureRlsOperationDispositions.Bind(native, unavailable, guarded);
                sourceOperationDispositionCount += operationDispositions.Count;
                tables.Add(new { table = name, sourceSchemaIdentity = native, sourceUnavailableOperations = unavailable,
                    sourceGuardedProbes = guarded, sourceOperationDispositions = operationDispositions });
            }
            Assert.Equal(19, blockedDirectOperations);
            Assert.Equal(33, sourceGuardedProbeCount);
            Assert.Equal(136, sourceOperationDispositionCount);
            var environment = await EnvironmentAsync(database);
            await WritePrivateAsync("draft-rls-source-reference.json", new
            {
                schemaVersion = 1, relationCatalogue = SecurityArchitectureRlsRelationCatalogue.HistoricalReceiptIdentity,
                candidateSha = Candidate(), testAssemblyDigest = await AssemblyDigestAsync(),
                approval = "DRAFT", ownerApproval = (string?)null, environment,
                environmentFingerprint = Digest(JsonSerializer.Serialize(environment)),
                executionScope = "ISOLATED_MIGRATED_SCHEMA_REFERENCE", productRlsAppliedCount = 0, tables
            });

            var sourceTenant = Guid.NewGuid();
            await SecurityArchitectureRlsRowFixtures.SeedAsync(database, sourceTenant, historicalForms: true);
            var sourceIds = await SecurityArchitectureRlsRelationCatalogue.CapturePreCutoverFormIdsAsync(database, sourceTenant);
            await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
            var current = await SecurityArchitectureRlsRelationCatalogue.AssertMigratedAsync(database);
            Assert.Equal(SecurityArchitectureRlsRelationCatalogue.DefaultTemplatePoliciesVersion, current.Version);
            await SecurityArchitectureRlsRelationCatalogue.AssertFormsCutoverAsync(database, sourceTenant, sourceIds);
            var aqTables = await SecurityArchitectureRlsRelationCatalogue.AssertCurrentAqSourcesAsync(database, current);
            var appliedRls = await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname='public' AND (c.relrowsecurity OR c.relforcerowsecurity)
                """);
            Assert.Equal(0L, appliedRls);
            Assert.Equal(0L, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                SELECT count(*) FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
                JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
                """));
            await WritePrivateAsync("draft-rls-relation-catalogue-transition.json", new
            {
                schemaVersion = 1, candidateSha = Candidate(), testAssemblyDigest = await AssemblyDigestAsync(),
                environment, approval = "DRAFT", ownerApproval = (string?)null, productRlsAppliedCount = appliedRls,
                prior = historical, current, aqTables
            });
        });
    }

    [PostgreSqlFact]
    public async Task CombinedPublicationAndExportCataloguePreservesEachMigrationBoundary()
    {
        await SecurityArchitectureRlsRelationCatalogue.WithHistoricalDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var boundaries = new (string Migration, string Version, bool Reservations, bool Bindings, bool Grants)[]
                {
                    ("20261209093500_AddInactiveSurveyFeedbackExportExecution", "aq-workspace-appearance-v11", false, false, false),
                    ("20261209095000_AddInactiveSurveyFeedbackExportArtifactReservations", "aq-export-artifact-reservations-v12", true, false, false),
                    ("20261210033013_AddSurveyTestPublicationBindings", "aq-test-publication-binding-v13", true, true, false),
                    ("20261210090000_AddInactiveSurveyFeedbackExportCompletion", "aq-test-publication-binding-v13", true, true, false),
                    ("20261210100000_AddInactiveSurveyFeedbackExportStoredGrants", "aq-stored-export-grants-v14", true, true, true),
                    ("20261213080327_AddWorkspaceSurveyPublication", "aq-workspace-surveys-v15", true, true, true),
                    ("20261213081514_BindWorkspaceSurveyPublicEntry", "aq-workspace-surveys-v15", true, true, true),
                    ("20261213083701_ScopeDurableExportToWorkspaceSurvey", "aq-workspace-surveys-v15", true, true, true),
                    (SecurityArchitectureRlsRelationCatalogue.PublicBranchBindingMigration,
                        SecurityArchitectureRlsRelationCatalogue.WorkspaceSurveyVersion, true, true, true),
                    (SecurityArchitectureRlsRelationCatalogue.WorkspaceHeaderMigration,
                        SecurityArchitectureRlsRelationCatalogue.WorkspaceHeaderVersion, true, true, true),
                    (SecurityArchitectureRlsRelationCatalogue.EventHeaderMigration,
                        SecurityArchitectureRlsRelationCatalogue.EventHeaderVersion, true, true, true),
                    (SecurityArchitectureRlsRelationCatalogue.SharedRegistrationMigration,
                        SecurityArchitectureRlsRelationCatalogue.SharedRegistrationVersion, true, true, true),
                    (SecurityArchitectureRlsRelationCatalogue.DefaultTemplatePoliciesMigration,
                        SecurityArchitectureRlsRelationCatalogue.DefaultTemplatePoliciesVersion, true, true, true),
                };

                async Task AssertBoundaryAsync((string Migration, string Version, bool Reservations, bool Bindings, bool Grants) boundary)
                {
                    await PostgreSqlMigrationTestDatabase.MigrateAsync(database, boundary.Migration);
                    var catalogue = await SecurityArchitectureRlsRelationCatalogue.AssertMigratedAsync(database);
                    Assert.Equal(boundary.Migration, catalogue.LatestMigration);
                    Assert.Equal(boundary.Version, catalogue.Version);
                    Assert.Equal(boundary.Reservations, catalogue.Relations.Any(row => row.Name == "survey_feedback_export_artifact_reservations"));
                    Assert.Equal(boundary.Bindings, catalogue.Relations.Any(row => row.Name == "survey_test_publication_bindings"));
                    Assert.Equal(boundary.Grants, catalogue.Relations.Any(row => row.Name == "survey_feedback_export_stored_grants"));
                    Assert.Equal(boundary.Version is SecurityArchitectureRlsRelationCatalogue.WorkspaceHeaderVersion
                        or SecurityArchitectureRlsRelationCatalogue.EventHeaderVersion
                        or SecurityArchitectureRlsRelationCatalogue.SharedRegistrationVersion
                        or SecurityArchitectureRlsRelationCatalogue.DefaultTemplatePoliciesVersion, catalogue.Relations.Any(row =>
                            row is { Name: "survey_published_headers", Kind: "r", TenantColumnType: "uuid" }));
                    Assert.Equal(boundary.Version is SecurityArchitectureRlsRelationCatalogue.SharedRegistrationVersion
                            or SecurityArchitectureRlsRelationCatalogue.DefaultTemplatePoliciesVersion,
                        catalogue.Relations.Any(row =>
                            row is { Name: "shared_registration_links", Kind: "r", TenantColumnType: "uuid" }));
                    foreach (var name in new[] { "survey_creation_intents", "survey_default_template_policies" })
                    {
                        Assert.Equal(boundary.Version == SecurityArchitectureRlsRelationCatalogue.DefaultTemplatePoliciesVersion,
                            catalogue.Relations.Any(row => row.Name == name && row.Kind == "r" && row.TenantColumnType == "uuid"));
                    }
                    await SecurityArchitectureRlsRelationCatalogue.AssertCurrentAqSourcesAsync(database, catalogue);
                }

                foreach (var boundary in boundaries)
                    await AssertBoundaryAsync(boundary);

                // Empty intermediate tables can be downgraded without discarding data.
                // Populated downgrade refusals remain covered by the existing feature tests.
                foreach (var boundary in boundaries.Reverse().Skip(1))
                    await AssertBoundaryAsync(boundary);

                await PostgreSqlMigrationTestDatabase.MigrateAsync(database);
                var final = await SecurityArchitectureRlsRelationCatalogue.AssertMigratedAsync(database);
                Assert.Equal(SecurityArchitectureRlsRelationCatalogue.DefaultTemplatePoliciesVersion, final.Version);
                await using var context = PostgreSqlMigrationTestDatabase.CreatePlatformContext(database);
                Assert.False(context.Database.HasPendingModelChanges());
            });
    }

    [PostgreSqlFact]
    public async Task ActualNativeGuardFunctionAndConstraintMutationsInvalidateRetainedSourceIdentity()
    {
        await PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
        {
            const string journal = "coglatas_ui_canonical_change_journal";
            const string files = "file_objects";
            var journalBaseline = await SecurityArchitectureRlsSchemaIdentity.CaptureAsync(database, journal);
            var fileBaseline = await SecurityArchitectureRlsSchemaIdentity.CaptureAsync(database, files);
            AssertNativeIdentity(journalBaseline, journal);
            AssertNativeIdentity(fileBaseline, files);
            var journalGuard = Assert.Single(journalBaseline.Guards, guard => guard.FunctionName == "coglatas_ui_reject_journal_rewrite");
            var fileConstraint = Assert.Single(fileBaseline.Constraints, constraint => constraint.ConstraintName == "FK_file_versions_file_objects_FileObjectId");
            var originalFunction = await PostgreSqlMigrationTestDatabase.ScalarAsync<string>(database, """
                SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                WHERE n.nspname='public' AND p.proname='coglatas_ui_reject_journal_rewrite'
                """);
            var originalConstraint = await PostgreSqlMigrationTestDatabase.ScalarAsync<string>(database, """
                SELECT pg_get_constraintdef(k.oid) FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
                WHERE c.relname='file_versions' AND k.conname='FK_file_versions_file_objects_FileObjectId'
                """);
            var controls = new List<object>();
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, "ALTER TABLE public." + Quote(journal) + " DISABLE TRIGGER " + Quote(journalGuard.TriggerName));
            try
            {
                var disabled = await SecurityArchitectureRlsSchemaIdentity.CaptureAsync(database, journal);
                Assert.NotEqual(journalBaseline.SchemaDigest, disabled.SchemaDigest);
                Assert.Equal("D", Assert.Single(disabled.Guards, guard => guard.TriggerName == journalGuard.TriggerName).Enabled);
                controls.Add(new { mechanism = "DISABLED_NATIVE_TRIGGER", baseline = journalBaseline, mutated = disabled });
            }
            finally { await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, "ALTER TABLE public." + Quote(journal) + " ENABLE TRIGGER " + Quote(journalGuard.TriggerName)); }
            Assert.Equal(journalBaseline.SchemaDigest, (await SecurityArchitectureRlsSchemaIdentity.CaptureAsync(database, journal)).SchemaDigest);

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
                CREATE OR REPLACE FUNCTION public.coglatas_ui_reject_journal_rewrite() RETURNS trigger
                LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$
                """);
            try
            {
                var weakened = await SecurityArchitectureRlsSchemaIdentity.CaptureAsync(database, journal);
                var weakenedGuard = Assert.Single(weakened.Guards, guard => guard.TriggerName == journalGuard.TriggerName);
                Assert.Equal(journalGuard.TriggerDefinitionDigest, weakenedGuard.TriggerDefinitionDigest);
                Assert.Equal(journalGuard.FunctionName, weakenedGuard.FunctionName);
                Assert.NotEqual(journalGuard.FunctionDefinitionDigest, weakenedGuard.FunctionDefinitionDigest);
                Assert.NotEqual(journalBaseline.SchemaDigest, weakened.SchemaDigest);
                controls.Add(new { mechanism = "SAME_NAME_WEAKENED_NATIVE_FUNCTION", baseline = journalBaseline, mutated = weakened });
            }
            finally { await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, originalFunction); }
            Assert.Equal(journalBaseline.SchemaDigest, (await SecurityArchitectureRlsSchemaIdentity.CaptureAsync(database, journal)).SchemaDigest);

            await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, "ALTER TABLE public.file_versions DROP CONSTRAINT " + Quote(fileConstraint.ConstraintName));
            try
            {
                var missing = await SecurityArchitectureRlsSchemaIdentity.CaptureAsync(database, files);
                Assert.DoesNotContain(missing.Constraints, constraint => constraint.ConstraintName == fileConstraint.ConstraintName);
                Assert.NotEqual(fileBaseline.SchemaDigest, missing.SchemaDigest);
                controls.Add(new { mechanism = "MISSING_NATIVE_REFERENCING_CONSTRAINT", baseline = fileBaseline, mutated = missing });
            }
            finally { await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, "ALTER TABLE public.file_versions ADD CONSTRAINT " + Quote(fileConstraint.ConstraintName) + " " + originalConstraint); }
            Assert.Equal(fileBaseline.SchemaDigest, (await SecurityArchitectureRlsSchemaIdentity.CaptureAsync(database, files)).SchemaDigest);
            Assert.Equal(3, controls.Count);
            await WritePrivateAsync("draft-rls-native-source-mutations.json", new
            {
                schemaVersion = 1, candidateSha = Candidate(), testAssemblyDigest = await AssemblyDigestAsync(), approval = "DRAFT",
                ownerApproval = (string?)null, executionScope = "ISOLATED_NATIVE_SOURCE_MUTATIONS", controls,
                productRlsAppliedCount = 0, preAvaloniaVerdict = "PRE-AVALONIA SEC-ARCH: BLOCKED"
            });
        });
    }

    private static void AssertNativeIdentity(SecurityArchitectureRlsSchemaIdentity.Snapshot native, string table)
    {
        Assert.Equal(table, native.Table);
        Assert.Matches("^[a-f0-9]{64}$", native.SchemaDigest);
        Assert.Equal(native.Guards.Count, native.Guards.Select(guard => guard.TriggerName).Distinct().Count());
        foreach (var guard in native.Guards)
        {
            Assert.All<string>([guard.TriggerName, guard.FunctionSchema, guard.FunctionName], name => Assert.Matches("^[A-Za-z_][A-Za-z0-9_]{0,62}$", name));
            Assert.Contains(guard.Enabled, (string[])["O", "D", "R", "A"]);
            Assert.InRange(guard.CommandMask, 1, 127);
            Assert.Equal(string.Empty, guard.IdentityArguments);
            Assert.All<string>([guard.TriggerDefinitionDigest, guard.FunctionDefinitionDigest], digest => Assert.Matches("^[a-f0-9]{64}$", digest));
        }
        foreach (var constraint in native.Constraints)
        {
            Assert.Matches("^[A-Za-z_][A-Za-z0-9_~]{0,62}$", constraint.ConstraintName);
            Assert.Matches("^[A-Za-z_][A-Za-z0-9_]{0,62}$", constraint.ConstraintTable);
            Assert.Contains(constraint.Kind, new[] { "c", "f", "p", "u", "x", "t", "n" });
            if (!constraint.Validated) Assert.Contains(constraint.Kind, new[] { "c", "f", "n" });
            Assert.True(constraint.Deferrable || !constraint.Deferred);
            if (constraint.Relationship == "OWNED") Assert.Equal(table, constraint.ConstraintTable);
            else
            {
                Assert.Equal("REFERENCING", constraint.Relationship);
                Assert.Equal("f", constraint.Kind);
                Assert.Equal(table, constraint.ReferencedTable);
            }
            Assert.Matches("^[a-f0-9]{64}$", constraint.DefinitionDigest);
        }
    }

    private static async Task<object> EnvironmentAsync(string database) => new
    {
        dotnetVersion = Environment.Version.ToString(), npgsqlVersion = typeof(NpgsqlConnection).Assembly.GetName().Version!.ToString(),
        postgresVersion = await PostgreSqlMigrationTestDatabase.ScalarAsync<string>(database, "SHOW server_version"), fixture = "isolated-migrated-postgresql"
    };

    private static string? Candidate()
    {
        var candidate = Environment.GetEnvironmentVariable("COGLATAS_SEC_ARCH_CANDIDATE_SHA");
        return candidate is not null && Regex.IsMatch(candidate, "^[a-f0-9]{40}$") ? candidate : null;
    }

    private static async Task<string> AssemblyDigestAsync()
    {
        await using var assembly = File.OpenRead(typeof(SecurityArchitectureRlsSourceReferenceTests).Assembly.Location);
        return Convert.ToHexString(await SHA256.HashDataAsync(assembly)).ToLowerInvariant();
    }

    private static string Digest(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();

    private static string Quote(string identifier)
    {
        Assert.Matches("^[A-Za-z_][A-Za-z0-9_]{0,62}$", identifier);
        return "\"" + identifier + "\"";
    }

    private static async Task WritePrivateAsync(string name, object receipt)
    {
        var directory = Environment.GetEnvironmentVariable("COGLATAS_SEC_ARCH_PRIVATE_INVENTORY_DIRECTORY");
        if (string.IsNullOrWhiteSpace(directory)) return;
        Directory.CreateDirectory(directory);
        await using var output = new FileStream(Path.Combine(directory, name), FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, useAsync: true);
        await JsonSerializer.SerializeAsync(output, receipt, JsonOptions);
    }
}
