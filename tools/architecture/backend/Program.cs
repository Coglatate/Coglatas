using System.Diagnostics;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Text.Json;
using Coglatas.Architecture.Backend;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

if (args.Length != 1)
    throw new ArgumentException("Expected output directory. Run at repository root after the capture build.");

using var git = Process.Start(new ProcessStartInfo("git", "rev-parse HEAD") { RedirectStandardOutput = true })!;
string revision = git.StandardOutput.ReadToEnd().Trim();
git.WaitForExit();
if (git.ExitCode != 0) throw new InvalidOperationException("Cannot read Git revision.");
Directory.CreateDirectory(args[0]);
using var output = new StreamWriter(Path.Combine(args[0], "backend.jsonl"));
output.NewLine = "\n";
using var symbols = new StreamWriter(Path.Combine(args[0], "symbols.jsonl"));
symbols.NewLine = "\n";
var inputs = Directory.GetFiles("src", "*.csproj", SearchOption.AllDirectories)
    .Select(path => new Project(Relative(path)))
    .ToDictionary(p => p.Assembly);
var declarations = new Dictionary<string, string>();
var methods = new Dictionary<string, string>();
var seen = new HashSet<string>();
var metrics = new List<object>();
foreach (var project in inputs.Values.OrderBy(p => p.Path, StringComparer.Ordinal))
    Visit(project);
DataInventory.Export(args[0], revision, declarations, output);
File.WriteAllText(Path.Combine(args[0], "compilations.json"), JsonSerializer.Serialize(metrics));

static string Relative(string file) => Path.GetRelativePath(".", file).Replace(Path.DirectorySeparatorChar, '/');

void Visit(Project p)
{
    if (!seen.Add(p.Path)) return;
    foreach (var file in p.Items('P'))
    {
        var target = inputs.Values.Single(i => i.Path == Relative(file));
        Visit(target);
        Emit(target.Path, "project", target.Assembly, targetAssembly: target.Assembly);
    }
    using (var reader = new PEReader(File.OpenRead(p.Lines[1])))
    {
        var metadata = reader.GetMetadataReader();
        foreach (var handle in metadata.AssemblyReferences)
        {
            var assembly = metadata.GetString(metadata.GetAssemblyReference(handle).Name);
            if (inputs.TryGetValue(assembly, out var target))
                Emit(target.Path, "assembly", assembly, targetAssembly: assembly);
        }
    }

    var lockPath = Path.Combine(Path.GetDirectoryName(p.Path)!, "packages.lock.json");
    var direct = p.Items('N').ToHashSet(StringComparer.OrdinalIgnoreCase);
    if (File.Exists(lockPath))
    {
        using var file = JsonDocument.Parse(File.ReadAllText(lockPath));
        foreach (var entry in file.RootElement.GetProperty("dependencies").GetProperty("net11.0").EnumerateObject())
        {
            if (entry.Value.GetProperty("type").GetString() == "Project") continue;
            Emit("pkg:" + entry.Name, "package", entry.Name + "@" + entry.Value.GetProperty("resolved").GetString(),
                directReference: direct.Contains(entry.Name));
            direct.Remove(entry.Name);
        }
    }
    foreach (var package in direct.Order(StringComparer.Ordinal))
        Emit("pkg:" + package, "package", package, resolved: false);

    var parse = CSharpParseOptions.Default.WithPreprocessorSymbols(p.Items('D'));
    var regexContext = p.Items('G').Select(Relative).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToArray();
    var files = p.Items('C').Select(Relative).Union(regexContext, StringComparer.Ordinal).Order(StringComparer.Ordinal).ToArray();
    var trees = files.Where(f => !f.Contains("/Migrations/", StringComparison.Ordinal))
        .Select(f => CSharpSyntaxTree.ParseText(File.ReadAllText(f), parse, f)).ToArray();
    var compilation = CSharpCompilation.Create(p.Assembly, trees,
        p.Items('R').Select(r => MetadataReference.CreateFromFile(r)),
        new CSharpCompilationOptions(p.Assembly == "Coglatas.Web" ? OutputKind.ConsoleApplication : OutputKind.DynamicallyLinkedLibrary));
    var errors = compilation.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error)
        .Select(d => new { d.Id, path = d.Location.SourceTree?.FilePath, line = d.Location.GetLineSpan().StartLinePosition.Line + 1 })
        .OrderBy(d => d.path, StringComparer.Ordinal).ThenBy(d => d.line).ThenBy(d => d.Id, StringComparer.Ordinal).ToArray();
    var analyzed = trees.Where(t => !t.FilePath.Contains("/obj/", StringComparison.Ordinal)).ToArray();
    var publicTypes = new SortedSet<string>(StringComparer.Ordinal);
    foreach (var tree in analyzed)
    {
        var model = compilation.GetSemanticModel(tree);
        foreach (var member in tree.GetRoot().DescendantNodes().OfType<MethodDeclarationSyntax>())
        {
            if (model.GetDeclaredSymbol(member)?.GetDocumentationCommentId() is { } id)
                methods.TryAdd(id, tree.FilePath);
        }
        foreach (var decl in tree.GetRoot().DescendantNodes().Where(n => n is BaseTypeDeclarationSyntax or DelegateDeclarationSyntax))
        {
            if (model.GetDeclaredSymbol(decl) is not INamedTypeSymbol type) continue;
            declarations.TryAdd(type.ToDisplayString(), tree.FilePath);
            if (type.DeclaredAccessibility == Accessibility.Public) publicTypes.Add(type.ToDisplayString());
        }
    }
    metrics.Add(new { revision, p.Assembly, inputs = files.Length, regexContext, analyzed = analyzed.Length, errors, publicTypes });
    Console.WriteLine($"{p.Assembly}: {analyzed.Length} sources, {errors.Length} reconstruction errors");
    foreach (var tree in analyzed)
    {
        var model = compilation.GetSemanticModel(tree);
        var root = tree.GetRoot();
        var declarationsHere = root.DescendantNodes().OfType<BaseNamespaceDeclarationSyntax>().ToArray();
        var ns = declarationsHere.FirstOrDefault()?.Name.ToString() ?? "";
        var emitted = new HashSet<(int, string, string, string)>();
        foreach (var node in root.DescendantNodes())
        {
            switch (node)
            {
                case SimpleNameSyntax name when model.GetSymbolInfo(name).Symbol is INamedTypeSymbol named:
                    string kind = name.Ancestors().FirstOrDefault(a => a is AttributeSyntax or BaseTypeSyntax
                        or TypeParameterConstraintClauseSyntax or ParameterSyntax or InvocationExpressionSyntax) switch
                    {
                        AttributeSyntax => "attribute",
                        BaseTypeSyntax => named.TypeKind == TypeKind.Interface ? "implements" : "inherits",
                        TypeParameterConstraintClauseSyntax => "constraint",
                        ParameterSyntax parameter when parameter.Parent?.Parent is ConstructorDeclarationSyntax or TypeDeclarationSyntax => "injection",
                        _ => "type"
                    };
                    Link(node, named, kind, named.Name);
                    break;
                case SimpleNameSyntax property when model.GetSymbolInfo(property).Symbol is IPropertySymbol prop:
                    if (prop.Type is INamedTypeSymbol { Name: "DbSet", TypeArguments.Length: 1 } set)
                        Link(node, set.TypeArguments[0], "data", prop.Name);
                    else if (property.Parent is MemberAccessExpressionSyntax member &&
                        member.Parent is AssignmentExpressionSyntax assignment && assignment.Left == member &&
                        prop.ContainingNamespace.ToString() == "Coglatas.Domain.Entities")
                        Link(node, prop.ContainingType, "mutation", prop.Name, true);
                    break;
                case InvocationExpressionSyntax invocation:
                    if (model.GetSymbolInfo(invocation).Symbol is not IMethodSymbol method)
                    {
                        Unknown(node, "call", "unbound");
                        break;
                    }
                    var owner = (method.ReducedFrom ?? method).ContainingType;
                    var methodName = method.Name;
                    if (owner is null) break;
                    Link(node, owner, method.IsExtensionMethod ? "extension" : "call", methodName, member: method);
                    if (methodName is "AddScoped" or "AddSingleton" or "AddTransient" or "AddHostedService" or "TryAddScoped")
                    {
                        foreach (var argument in method.TypeArguments)
                            Link(node, argument, "registration", methodName, true);
                        if (method.TypeArguments.Length == 0) Unknown(node, "registration", methodName);
                    }
                    if (methodName is "GetService" or "GetRequiredService" or "CreateInstance" or "GetTypes" or "GetType")
                        Unknown(node, "resolution", methodName);
                    if (methodName.StartsWith("ExecuteSql", StringComparison.Ordinal) ||
                        methodName.StartsWith("FromSql", StringComparison.Ordinal) ||
                        methodName.StartsWith("SqlQuery", StringComparison.Ordinal) ||
                        methodName.StartsWith("ExecuteReader", StringComparison.Ordinal))
                        Unknown(node, "sql", methodName);
                    if (methodName.Contains("Transaction", StringComparison.Ordinal) ||
                        methodName is "SaveChangesAsync" or "CommitAsync" or "RollbackAsync" or "ExecuteActivationAsync")
                        Link(node, owner, "transaction", methodName, true, true, method);
                    if (owner.Name is "IAuthorizationStateChangePublisher" or "AuthorizationStateChangePublisher" or
                        "IBusinessInvalidationPublisher" or "BusinessInvalidationPublisher" or "ITransactionalOutbox" ||
                        (owner.Name == "IOutboxEventRepository" && methodName is "AddAsync" or "ReplayAsync"))
                        Link(node, owner, "event", methodName, true, true, method);
                    if (owner.Name is "HttpClient" or "IClientProxy" or "ISingleClientProxy" or "IMemoryCache" or "IDistributedCache")
                        Unknown(node, "runtime", owner.Name + "." + methodName);
                    if (owner.Name == "DbSet" && methodName is "Add" or "AddAsync" or "AddRange" or "AddRangeAsync"
                        or "Remove" or "RemoveRange" or "Update" or "UpdateRange")
                        Link(node, owner.TypeArguments[0], "write", methodName);
                    break;
                case AssignmentExpressionSyntax add when add.IsKind(SyntaxKind.AddAssignmentExpression)
                    && model.GetSymbolInfo(add.Left).Symbol is IEventSymbol subscription:
                    Link(node, subscription.ContainingType, "event", subscription.Name);
                    break;
            }
        }

        void Unknown(SyntaxNode node, string kind, string detail) =>
            Evidence(node, "unknown:" + detail, kind, detail, "", "", false, false);

        void Link(SyntaxNode node, ITypeSymbol type, string kind, string detail, bool inferred = false, bool keepExternal = false, IMethodSymbol? member = null)
        {
            var assembly = type.ContainingAssembly?.Name ?? "";
            var key = type.OriginalDefinition.ToDisplayString();
            if (!inputs.ContainsKey(assembly))
            {
                if (keepExternal) Unknown(node, kind, detail);
                return;
            }
            var found = declarations.TryGetValue(key, out var target);
            if (member is not null)
            {
                var method = (member.ReducedFrom ?? member).OriginalDefinition;
                if (method.GetDocumentationCommentId() is { } id && methods.TryGetValue(id, out var file))
                {
                    target = file;
                    found = true;
                }
                else inferred = true;
            }
            if (target == tree.FilePath) return;
            Evidence(node, target ?? "unknown:" + key, kind, key + "." + detail,
                assembly, type.ContainingNamespace?.ToString() ?? "", found, inferred);
        }

        void Evidence(SyntaxNode node, string target, string kind, string detail, string assembly, string targetNs, bool found, bool inferred)
        {
            int line = node.GetLocation().GetLineSpan().StartLinePosition.Line + 1;
            if (!emitted.Add((line, target, kind, detail))) return;
            // Preserve the original observation and its de-duplication key. Recover the
            // static operation separately from runtime dispatch and affected rows.
            if (!found)
            {
                var operation = model.GetOperation(node);
                var call = (operation as Microsoft.CodeAnalysis.Operations.IInvocationOperation)?.TargetMethod;
                var requested = call?.TypeArguments.Length == 1 ? call.TypeArguments[0] : null;
                var requestedType = requested?.OriginalDefinition.ToDisplayString();
                var tokenFile = requestedType is null ? null : declarations.GetValueOrDefault(requestedType);
                var symbol = model.GetSymbolInfo(node).Symbol;
                var container = symbol?.ContainingType;
                symbols.WriteLine(JsonSerializer.Serialize(new
                {
                    revision, type = kind, location = tree.FilePath + ":" + line, evidence = detail,
                    operation = operation?.Kind.ToString(), method = call?.OriginalDefinition.ToDisplayString(),
                    provider = call?.ContainingAssembly?.Name, requestedType, tokenFile,
                    localFunction = symbol is IMethodSymbol { MethodKind: MethodKind.LocalFunction },
                    anonymous = symbol is INamedTypeSymbol { IsAnonymousType: true } || container?.IsAnonymousType == true,
                    declaration = symbol?.Locations.FirstOrDefault(l => l.IsInSource)?.SourceTree?.FilePath
                }));
            }
            Emit(target, kind, detail, tree.FilePath, line, ns, targetNs, assembly, found, inferred);
        }
    }

    void Emit(string target, string type, string evidence, string? path = null, int line = 1,
        string sourceNamespace = "", string targetNamespace = "", string targetAssembly = "",
        bool resolved = true, bool inferred = false, bool directReference = true)
    {
        string source = path ?? p.Path;
        output.WriteLine(JsonSerializer.Serialize(new
        {
            source, target, type, location = source + ":" + line, evidence,
            scope = type is "call" or "extension" or "event" or "write" or "data" or "transaction" or "sql"
                or "registration" or "resolution" or "runtime" or "mutation" ? "runtime" : "build",
            sourceNamespace, targetNamespace, sourceAssembly = p.Assembly, targetAssembly, revision,
            direct = directReference, confidence = !resolved ? "unknown" : inferred ? "inferred" : "high",
            resolution = resolved ? "resolved" : "unresolved"
        }));
    }
}

internal sealed class Project(string path)
{
    internal string Path { get; } = path;
    internal string[] Lines { get; } = File.ReadAllLines(System.IO.Path.Combine(
        System.IO.Path.GetDirectoryName(path)!, "obj", "Debug", "net11.0", "architecture.inputs"));
    internal string Assembly => Lines[0];
    internal IEnumerable<string> Items(char key) => Lines.Skip(2).Where(s => s.StartsWith(key)).Select(s => s[1..]);
}
