using Coglatas.Application.Common.Interfaces;
using Coglatas.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using System.Text.Json;

namespace Coglatas.Architecture.Backend;

internal static class DataInventory
{
    public static void Export(string directory, string revision, Dictionary<string, string> declarations, StreamWriter output)
    {
        using var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseNpgsql().Options, new NoTenant());
        var rows = new List<object>();
        foreach (var entity in db.Model.GetEntityTypes().OrderBy(e => e.Name, StringComparer.Ordinal))
        {
            var source = declarations.GetValueOrDefault(entity.Name, "unknown:" + entity.Name);
            var keys = entity.GetForeignKeys().OrderBy(f => f.PrincipalEntityType.Name, StringComparer.Ordinal)
                .Select(f => new
                {
                    principal = f.PrincipalEntityType.GetTableName(),
                    target = declarations.GetValueOrDefault(f.PrincipalEntityType.Name, "unknown:" + f.PrincipalEntityType.Name),
                    columns = f.Properties.Select(c => c.Name).ToArray(),
                    principalKey = f.PrincipalKey.Properties.Select(c => c.Name).ToArray(),
                    physicalColumns = f.Properties.Select(Column).ToArray(),
                    physicalPrincipalKey = f.PrincipalKey.Properties.Select(Column).ToArray(),
                    nullable = f.Properties.Select(c => c.IsNullable).ToArray(),
                    required = f.IsRequired,
                    unique = f.IsUnique,
                    navigation = f.DependentToPrincipal?.Name,
                    inverse = f.PrincipalToDependent?.Name,
                    deleteBehavior = f.DeleteBehavior.ToString()
                }).ToArray();
            foreach (var fk in keys)
            {
                bool missing = source.StartsWith("unknown:", StringComparison.Ordinal) || fk.target.StartsWith("unknown:", StringComparison.Ordinal);
                output.WriteLine(JsonSerializer.Serialize(new
                {
                    source, fk.target, type = "foreignKey", location = "src/Coglatas.Infrastructure/Persistence/AppDbContext.cs:419",
                    evidence = $"{entity.GetTableName()}({string.Join(",", fk.columns)}) -> {fk.principal} ({fk.deleteBehavior})",
                    revision, direct = true, scope = "runtime", confidence = "high", resolution = missing ? "unresolved" : "resolved"
                }));
            }
            rows.Add(new
            {
                revision, source, entity = entity.Name, table = entity.GetTableName(), schema = entity.GetSchema(),
                view = entity.GetViewName(), primaryKey = entity.FindPrimaryKey()?.Properties.Select(c => c.Name),
                tenantId = entity.FindProperty("TenantId") != null, queryFilter = entity.GetDeclaredQueryFilters().Any(),
                foreignKeys = keys, migrations = "Coglatas.Infrastructure", canonicalOwner = "UNKNOWN",
                approvedReaders = (string[]?)null, approvedWriters = (string[]?)null,
                transaction = "UNKNOWN", audit = "UNKNOWN", retention = "UNKNOWN", classification = "unresolved"
            });
        }
        File.WriteAllText(Path.Combine(directory, "ownership.json"), JsonSerializer.Serialize(rows));
        File.WriteAllText(Path.Combine(directory, "migrations.json"), JsonSerializer.Serialize(db.Database.GetMigrations()));
    }

    // Keep CLR property names for graph identity. Compare store names separately.
    private static string Column(IProperty property)
    {
        var table = StoreObjectIdentifier.Create(property.DeclaringType, StoreObjectType.Table)
            ?? throw new InvalidOperationException($"Missing table for {property.Name}");
        return property.GetColumnName(table)
            ?? throw new InvalidOperationException($"Unmapped foreign key column {property.Name}");
    }

    private sealed class NoTenant : ICurrentTenant
    {
        public Guid TenantId => Guid.Empty;
        public bool IsAvailable => false;
        public string? TenantSlug => null;
        public bool IsPlatformScope => false;
    }
}
