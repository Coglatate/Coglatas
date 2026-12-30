using System.Text.RegularExpressions;
using ArchUnitNET.Domain;
using ArchUnitNET.Domain.Exceptions;
using ArchUnitNET.Fluent;
using ArchUnitNET.Loader;
using ArchUnitNET.xUnit;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Persistence;
using Xunit;
using static ArchUnitNET.Fluent.ArchRuleDefinition;

namespace Coglatas.Architecture.Tests;

public sealed class LayerDependencyTests
{
    private static readonly System.Reflection.Assembly DomainAssembly =
        System.Reflection.Assembly.Load("Coglatas.Domain");

    private static readonly System.Reflection.Assembly ApplicationAssembly =
        System.Reflection.Assembly.Load("Coglatas.Application");

    private static readonly System.Reflection.Assembly InfrastructureAssembly =
        System.Reflection.Assembly.Load("Coglatas.Infrastructure");

    private static readonly System.Reflection.Assembly WebAssembly =
        System.Reflection.Assembly.Load("Coglatas.Web");

    private static readonly Lazy<ArchUnitNET.Domain.Architecture> LoadedArchitecture = new(() => new ArchLoader()
        .LoadAssemblies(
            DomainAssembly,
            ApplicationAssembly,
            InfrastructureAssembly,
            WebAssembly)
        .Build());

    private static readonly IObjectProvider<IType> DomainLayer =
        Types().That().ResideInAssembly(DomainAssembly).As("Domain");

    private static readonly IObjectProvider<IType> ApplicationLayer =
        Types().That().ResideInAssembly(ApplicationAssembly).As("Application");

    private static readonly IObjectProvider<IType> InfrastructureLayer =
        Types().That().ResideInAssembly(InfrastructureAssembly).As("Infrastructure");

    private static readonly IObjectProvider<IType> WebLayer =
        Types().That().ResideInAssembly(WebAssembly).As("Web");

    [Fact]
    public void Domain_DoesNotDependOnApplication()
    {
        AssertNoDependency(DomainLayer, ApplicationLayer, "Domain must remain independent of Application.");
    }

    [Fact]
    public void Domain_DoesNotDependOnInfrastructure()
    {
        AssertNoDependency(DomainLayer, InfrastructureLayer, "Domain must remain independent of Infrastructure.");
    }

    [Fact]
    public void Domain_DoesNotDependOnWeb()
    {
        AssertNoDependency(DomainLayer, WebLayer, "Domain must remain independent of the web host.");
    }

    [Fact]
    public void Application_DoesNotDependOnInfrastructure()
    {
        AssertNoDependency(
            ApplicationLayer,
            InfrastructureLayer,
            "Application may depend on Domain, but not on Infrastructure.");
    }

    [Fact]
    public void Application_DoesNotDependOnWeb()
    {
        AssertNoDependency(ApplicationLayer, WebLayer, "Application must remain independent of the web host.");
    }

    [Fact]
    public void Infrastructure_DoesNotDependOnWeb()
    {
        AssertNoDependency(InfrastructureLayer, WebLayer, "Infrastructure must remain independent of the web host.");
    }

    [Fact]
    public void LayerRuleRejectsAnUnloadedTargetAssembly()
    {
        var domainOnly = new ArchLoader().LoadAssemblies(DomainAssembly).Build();

        var error = Assert.Throws<AssemblyDoesNotExistInArchitecture>(() =>
            AssertNoDependency(DomainLayer, ApplicationLayer, "Synthetic missing target assembly.", domainOnly));
        Assert.Contains(ApplicationAssembly.GetName().Name!, error.Message);
    }

    [Fact]
    public void LayerRuleRejectsAnEmptySourceSelection()
    {
        var missing = Types().That().HaveFullNameMatching("^Coglatas.Example.AbsentFixture$");

        var error = Assert.ThrowsAny<Xunit.Sdk.XunitException>(() =>
            AssertNoDependency(missing, DomainLayer, "Synthetic missing source type."));
        Assert.Contains("source layer type selection is empty", error.Message);
    }

    [Fact]
    public void LayerRuleRecognizesAnActualForbiddenDependency()
    {
        var invalid = new InfrastructureSignatureFixture(null);
        var valid = new DomainSignatureFixture(new Tenant());
        Assert.Null(invalid.Context);
        Assert.IsType<Tenant>(valid.Tenant);
        var architecture = new ArchLoader()
            .LoadAssemblies(typeof(LayerDependencyTests).Assembly, DomainAssembly, InfrastructureAssembly)
            .Build();
        var invalidFixture = ExactType(typeof(InfrastructureSignatureFixture));
        var validFixture = ExactType(typeof(DomainSignatureFixture));
        Assert.Single(invalidFixture.GetObjects(architecture));
        Assert.Single(validFixture.GetObjects(architecture));
        Assert.Contains(InfrastructureLayer.GetObjects(architecture), type => type.FullName == typeof(AppDbContext).FullName);

        const string reason = "An application-layer signature must not expose an infrastructure implementation.";
        AssertNoDependency(validFixture, InfrastructureLayer, reason, architecture);
        var error = Assert.Throws<FailedArchRuleException>(() =>
            AssertNoDependency(invalidFixture, InfrastructureLayer, reason, architecture));
        Assert.Contains(typeof(InfrastructureSignatureFixture).Name, error.Message, StringComparison.Ordinal);
        Assert.Contains(typeof(AppDbContext).FullName!, error.Message, StringComparison.Ordinal);

        static IObjectProvider<IType> ExactType(System.Type type) =>
            Types().That().HaveFullNameMatching("^" + Regex.Escape(type.FullName!) + "$");
    }

    private static void AssertNoDependency(
        IObjectProvider<IType> source,
        IObjectProvider<IType> forbidden,
        string reason,
        ArchUnitNET.Domain.Architecture? architecture = null)
    {
        architecture ??= LoadedArchitecture.Value;
        Assert.True(source.GetObjects(architecture).Any(), "The source layer type selection is empty.");
        Assert.True(forbidden.GetObjects(architecture).Any(), "The forbidden layer type selection is empty.");
        IArchRule rule = Types()
            .That()
            .Are(source)
            .Should()
            .NotDependOnAny(forbidden)
            .Because(reason);

        rule.Check(architecture);
    }

    private sealed class DomainSignatureFixture(Tenant tenant)
    {
        public Tenant Tenant { get; } = tenant;
    }

    private sealed class InfrastructureSignatureFixture(AppDbContext? context)
    {
        public AppDbContext? Context { get; } = context;
    }
}
