using System.Data.Common;
using Coglatas.Application.Common.Tenancy;
using Coglatas.Application.Projects;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Coglatas.Tests.PostgreSql;

public sealed class TaskAccountProjectionPostgreSqlTests
{
    [PostgreSqlFact]
    [Trait("Category", "PostgreSQLIntegration")]
    public Task SourceChoicesRetainScopeAndOrderWithoutReadingAccountSettings() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async database =>
            {
                var scope = new CurrentTenantService();
                scope.SetPlatformScope();
                var observer = new AccountReader();
                var options = new DbContextOptionsBuilder<AppDbContext>()
                    .UseNpgsql(database).AddInterceptors(observer).Options;
                await using var db = new AppDbContext(options, scope);
                var tenant = new Tenant { Name = "Source", DisplayName = "Source", Slug = "source" };
                var other = new Tenant { Name = "Other", DisplayName = "Other", Slug = "other" };
                var user = new User
                {
                    Email = "source@example.test", NormalizedEmail = "SOURCE@EXAMPLE.TEST",
                    DisplayName = "Source reader", Status = UserStatus.Active
                };
                db.Tenants.AddRange(tenant, other);
                db.Users.Add(user);
                await db.SaveChangesAsync();

                IntegrationAccount Account(string name, IntegrationAccountStatus status) =>
                    new() { DisplayName = name, CreatedByUserId = user.Id, Status = status };

                scope.SetTenant(other.Id, other.Slug);
                db.IntegrationAccounts.Add(Account("Foreign", IntegrationAccountStatus.Active));
                await db.SaveChangesAsync();

                scope.SetTenant(tenant.Id, tenant.Slug);
                var first = Account("Alpha", IntegrationAccountStatus.Draft);
                var second = Account("Beta", IntegrationAccountStatus.Active);
                var removed = Account("Removed", IntegrationAccountStatus.Active);
                removed.MarkDeleted(DateTimeOffset.UtcNow);
                db.IntegrationAccounts.AddRange(second, removed, first, Account("Deleted", IntegrationAccountStatus.Deleted));
                await db.SaveChangesAsync();
                db.ChangeTracker.Clear();

                var optionsForTask = await new TaskExecutionScopeRepository(db).ListActiveIntegrationAccountsAsync();

                Assert.Collection(optionsForTask,
                    row => Assert.Equal(new TaskExecutionAccountOption(first.Id, first.DisplayName), row),
                    row => Assert.Equal(new TaskExecutionAccountOption(second.Id, second.DisplayName), row));
                Assert.Empty(db.ChangeTracker.Entries<IntegrationAccount>());
                Assert.Equal(1, observer.Reads);
                Assert.False(observer.ReadSettings);
            });

    private sealed class AccountReader : DbCommandInterceptor
    {
        public int Reads { get; private set; }
        public bool ReadSettings { get; private set; }

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            if (command.CommandText.StartsWith("SELECT", StringComparison.Ordinal) &&
                command.CommandText.Contains("integration_accounts", StringComparison.Ordinal))
            {
                Reads++;
                ReadSettings |= command.CommandText.Contains("SettingsJson", StringComparison.Ordinal);
            }

            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }
}
