using System.Collections.Immutable;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.FindSymbols;
using Microsoft.CodeAnalysis.QuickInfo;
using Microsoft.CodeAnalysis.Text;

static class Semantics
{
    public static async Task<List<object>> Query(Document document, int position, string operation, string? newName)
    {
        var result = new List<object>();
        var root = await document.GetSyntaxRootAsync();
        var model = await document.GetSemanticModelAsync();
        if (root == null || model == null || root.FullSpan.Length == 0) return result;
        if (operation == "hover")
        {
            var service = QuickInfoService.GetService(document);
            var info = service == null ? null : await service.GetQuickInfoAsync(document, position);
            if (info != null)
                result.Add(new { start = info.Span.Start, length = info.Span.Length,
                    sections = info.Sections.Select(section => new { kind = section.Kind, text = string.Concat(section.TaggedParts.Select(part => part.Text)) }) });
            return result;
        }
        if (operation == "signature") return Signatures(root, model, position);

        var symbol = await SymbolFinder.FindSymbolAtPositionAsync(document, position);
        if (symbol == null) return result;
        if (operation == "definition")
        {
            var source = await SymbolFinder.FindSourceDefinitionAsync(symbol, document.Project.Solution) ?? symbol;
            foreach (var location in source.Locations.Where(location => location.IsInSource))
                result.Add(Location(location, root.SyntaxTree));
            if (result.Count == 0 && source.Locations.Any(location => location.IsInMetadata))
            {
                var declaration = source.ToDisplayString(SymbolDisplayFormat.CSharpErrorMessageFormat);
                var assembly = source.ContainingAssembly?.Identity.ToString() ?? "metadata";
                var header = $"// Metadata declaration (not decompiled implementation)\n// Assembly: {assembly}\n\n";
                var docs = source.GetDocumentationCommentXml();
                var content = header + declaration + "\n" + (string.IsNullOrWhiteSpace(docs) ? "" : "\n" + string.Join("\n", docs.Split('\n').Select(line => "// " + line)));
                result.Add(new { metadata = true, name = source.Name, content, startLine = 3, startCharacter = 0, endLine = 3, endCharacter = declaration.Length });
            }
            return result;
        }
        if (operation != "highlights" && operation != "localRename")
            throw new InvalidOperationException("Unknown semantic operation");
        // A local cannot be referenced from another Blade file; project-wide member rename cannot make that guarantee.
        if (operation == "localRename" && symbol is not ILocalSymbol) return result;
        if (operation == "localRename" && newName != null)
        {
            if (!SyntaxFacts.IsValidIdentifier(newName) || (!newName.StartsWith('@') && SyntaxFacts.GetKeywordKind(newName) != SyntaxKind.None)) throw new InvalidOperationException("Invalid C# identifier.");
            var value = newName.TrimStart('@');
            // Reject collisions anywhere in this render method, including nested scopes and projected page members.
            if (value != symbol.Name && (root.DescendantTokens().Any(token => token.IsKind(SyntaxKind.IdentifierToken) && token.ValueText == value)
                || model.LookupSymbols(position, name: value).Any()))
                throw new InvalidOperationException("Rename conflicts with an existing identifier in this view.");
        }
        var references = await SymbolFinder.FindReferencesAsync(symbol, document.Project.Solution,
            ImmutableHashSet.Create(document));
        var spans = new HashSet<TextSpan>();
        foreach (var location in symbol.Locations.Where(location => location.SourceTree == root.SyntaxTree))
            if (spans.Add(location.SourceSpan))
                result.Add(new { start = location.SourceSpan.Start, length = location.SourceSpan.Length, definition = true });
        foreach (var reference in references)
            foreach (var location in reference.Locations.Where(location => location.Document.Id == document.Id))
                if (spans.Add(location.Location.SourceSpan))
                    result.Add(new { start = location.Location.SourceSpan.Start, length = location.Location.SourceSpan.Length, definition = false });
        return result;
    }

    static object Location(Location location, SyntaxTree generated)
    {
        var lines = location.GetLineSpan();
        return new { generated = location.SourceTree == generated, path = lines.Path,
            start = location.SourceSpan.Start, length = location.SourceSpan.Length,
            startLine = lines.StartLinePosition.Line, startCharacter = lines.StartLinePosition.Character,
            endLine = lines.EndLinePosition.Line, endCharacter = lines.EndLinePosition.Character };
    }

    static List<object> Signatures(SyntaxNode root, SemanticModel model, int position)
    {
        var result = new List<object>();
        var token = root.FindToken(Math.Clamp(position - 1, 0, root.FullSpan.End - 1));
        // Do not show an outer call's signature once the cursor has left its parentheses.
        var arguments = token.Parent?.AncestorsAndSelf().OfType<ArgumentListSyntax>().FirstOrDefault(list =>
            position >= list.OpenParenToken.Span.End && (list.CloseParenToken.IsMissing || position <= list.CloseParenToken.SpanStart));
        if (arguments == null) return result;
        var call = arguments.Parent;
        IEnumerable<IMethodSymbol> methods;
        if (call is InvocationExpressionSyntax invocation)
            methods = model.GetMemberGroup(invocation.Expression).OfType<IMethodSymbol>();
        else if (call is BaseObjectCreationExpressionSyntax creation)
            methods = (model.GetTypeInfo(creation).Type as INamedTypeSymbol)?.InstanceConstructors ?? [];
        else return result;
        var selected = call == null ? null : model.GetSymbolInfo(call).Symbol;
        var index = arguments.Arguments.GetSeparators().Count(separator => separator.SpanStart < position);
        var argument = arguments.Arguments.ElementAtOrDefault(index);
        foreach (var method in methods.Where(method => model.IsAccessible(position, method)).Distinct(SymbolEqualityComparer.Default).OfType<IMethodSymbol>())
        {
            var parameter = argument?.NameColon is { } named
                ? Array.FindIndex(method.Parameters.ToArray(), p => p.Name == named.Name.Identifier.ValueText)
                : index;
            if (method.Parameters.LastOrDefault()?.IsParams == true) parameter = Math.Min(parameter, method.Parameters.Length - 1);
            result.Add(new { label = method.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat),
                parameters = method.Parameters.Select(p => p.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat)),
                activeParameter = Math.Max(0, parameter), selected = SymbolEqualityComparer.Default.Equals(selected, method) });
        }
        return result;
    }
}
