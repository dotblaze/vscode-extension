using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

static class Routes
{
    record Entry(string Name, Location Location);

    static bool Is(IMethodSymbol? method, string type, string name) => method?.Name == name &&
        method.ContainingType.Name == type && method.ContainingNamespace.ToDisplayString() == "DotBlaze";

    static IMethodSymbol? Method(SemanticModel model, InvocationExpressionSyntax call) =>
        model.GetSymbolInfo(call).Symbol as IMethodSymbol;

    static IEnumerable<InvocationExpressionSyntax> Chain(InvocationExpressionSyntax call)
    {
        for (InvocationExpressionSyntax? current = call; current != null;)
        {
            yield return current;
            current = (current.Expression as MemberAccessExpressionSyntax)?.Expression as InvocationExpressionSyntax;
        }
    }

    static string? Constant(SemanticModel model, InvocationExpressionSyntax call)
    {
        var expression = call.ArgumentList.Arguments.FirstOrDefault()?.Expression;
        return expression == null ? null : model.GetConstantValue(expression).Value as string;
    }

    // shortcut: inspect inline declarations, not runtime registration; indirect/dynamic group names need framework route metadata.
    static string? Prefix(SemanticModel model, InvocationExpressionSyntax declaration)
    {
        var prefix = "";
        foreach (var lambda in declaration.Ancestors().OfType<LambdaExpressionSyntax>().Reverse())
        {
            if (lambda.Parent is not ArgumentSyntax { Parent.Parent: InvocationExpressionSyntax group }) continue;
            var method = Method(model, group);
            if (!Is(method, "RouteGroupBuilder", "Group") && !Is(method, "Route", "Group")) continue;
            var chain = Chain(group).Reverse().ToArray();
            // A stored builder could have been assigned a prefix elsewhere; do not invent an unprefixed name.
            if (Method(model, chain[0])?.ContainingType.Name != "Route") return null;
            foreach (var call in chain)
            {
                var item = Method(model, call);
                if (!Is(item, "Route", "Name") && !Is(item, "RouteGroupBuilder", "Name")) continue;
                var name = Constant(model, call);
                if (name == null) return null;
                prefix += name;
            }
        }
        return prefix;
    }

    static async Task<List<Entry>> Entries(Project project, DocumentId generated)
    {
        var entries = new List<Entry>();
        foreach (var document in project.Documents.Where(document => document.Id != generated))
        {
            var root = await document.GetSyntaxRootAsync();
            var model = await document.GetSemanticModelAsync();
            if (root == null || model == null) continue;
            foreach (var call in root.DescendantNodes().OfType<InvocationExpressionSyntax>())
            {
                if (call.Expression is not MemberAccessExpressionSyntax { Name.Identifier.ValueText: "Name" or "Resource" }) continue;
                var method = Method(model, call);
                if (Is(method, "RouteDefinition", "Name"))
                {
                    // Only fluent registrations are knowable without executing application code.
                    var chain = Chain(call).ToArray();
                    if (Method(model, chain[^1]) is not { ContainingType.Name: "Route", Name: "Get" or "Post" or "Put" or "Patch" or "Delete" }) continue;
                    if (call.Ancestors().OfType<InvocationExpressionSyntax>().Any(parent =>
                        Chain(parent).Contains(call) && Is(Method(model, parent), "RouteDefinition", "Name"))) continue;
                    var name = Constant(model, call);
                    var prefix = Prefix(model, call);
                    if (name != null && prefix != null)
                        entries.Add(new(prefix + name, call.ArgumentList.Arguments[0].Expression.GetLocation()));
                }
                else if (Is(method, "Route", "Resource"))
                {
                    var routePath = Constant(model, call);
                    var prefix = Prefix(model, call);
                    if (routePath == null || prefix == null || method!.TypeArguments.FirstOrDefault() is not INamedTypeSymbol controller) continue;
                    var segment = routePath.TrimEnd('/').Split('/').Last();
                    var actions = new HashSet<string>();
                    for (var type = controller; type != null; type = type.BaseType)
                        foreach (var member in type.GetMembers().OfType<IMethodSymbol>())
                            if (!member.IsStatic && member.DeclaredAccessibility == Accessibility.Public)
                                actions.Add(member.Name);
                    foreach (var action in new[] { "Index", "Create", "Store", "Show", "Edit", "Update", "Destroy" })
                        if (actions.Contains(action))
                            entries.Add(new(prefix + segment + "." + action.ToLowerInvariant(), call.GetLocation()));
                }
            }
        }
        return entries;
    }

    public static async Task<List<object>?> Query(Document document, int position, string operation)
    {
        if (operation != "completion" && operation != "definition") return null;
        var root = await document.GetSyntaxRootAsync();
        var model = await document.GetSemanticModelAsync();
        if (root == null || model == null || position == 0) return null;
        var token = root.FindToken(position - 1);
        if (!token.IsKind(SyntaxKind.StringLiteralToken) || !token.Text.StartsWith('"') || token.Text.StartsWith("\"\"\"")) return null;
        if (token.Parent is not LiteralExpressionSyntax { Parent: ArgumentSyntax argument } ||
            argument.Parent is not ArgumentListSyntax { Parent: InvocationExpressionSyntax call } arguments || arguments.Arguments[0] != argument) return null;
        var method = Method(model, call);
        if (!Is(method, "DotBlazePage", "Route") && !Is(method, "Url", "Route") && !Is(method, "UrlHelperExtensions", "Route")) return null;
        var start = token.SpanStart + 1;
        var closed = token.Text.EndsWith('"') && token.Text.Length > 1;
        var end = closed ? token.Span.End - 1 : position;
        if (position < start || position > end) return null;
        var entries = await Entries(document.Project, document.Id);
        if (operation == "definition")
        {
            return entries.Where(entry => entry.Name == token.ValueText).Select(entry =>
            {
                var span = entry.Location.GetLineSpan();
                return (object)new { generated = false, path = span.Path,
                    startLine = span.StartLinePosition.Line, startCharacter = span.StartLinePosition.Character,
                    endLine = span.EndLinePosition.Line, endCharacter = span.EndLinePosition.Character };
            }).ToList();
        }
        // JSON and normal C# strings share the escapes used by route names, except JSON's \u escapes are also valid C#.
        return entries.DistinctBy(entry => entry.Name).OrderBy(entry => entry.Name).Select(entry => (object)new {
            label = entry.Name, insertText = System.Text.Json.JsonSerializer.Serialize(entry.Name)[1..^1],
            start, length = end - start, tags = new[] { "Route" }, sortText = entry.Name, filterText = entry.Name
        }).ToList();
    }
}
