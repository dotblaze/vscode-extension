using System.Text.Json;
using Microsoft.Build.Locator;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Completion;
using Microsoft.CodeAnalysis.MSBuild;
using Microsoft.CodeAnalysis.Text;

Console.InputEncoding = new System.Text.UTF8Encoding(false);
Console.OutputEncoding = new System.Text.UTF8Encoding(false);
MSBuildWorkspace? workspace = null;
(string Project, string Configuration, string TargetFramework)? projectContext = null;
var json = new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
Project? project = null;
while (await Console.In.ReadLineAsync() is { } line)
{
    Request? request = null;
    try
    {
        request = JsonSerializer.Deserialize<Request>(line, json) ?? throw new InvalidOperationException("Empty request");
        if (request.Position < 0 || request.Position > request.Source.Length || !Path.IsPathFullyQualified(request.Project))
            throw new InvalidOperationException("Invalid completion request");
        if (request.Operation == "bladeDiagnostics")
        {
            var error = DotBlaze.Build.BladeCompiler.Validate(request.Source);
            object[] diagnostics = error.HasValue ? [new { start = error.Value.Start, length = error.Value.Length, message = error.Value.Message, code = "BLADE001" }] : [];
            Console.WriteLine(JsonSerializer.Serialize(new { id = request.Id, items = diagnostics }, json));
            continue;
        }
        if (!MSBuildLocator.IsRegistered) MSBuildLocator.RegisterDefaults();
        var configuration = request.Configuration ?? "Debug";
        var targetFramework = request.TargetFramework ?? "";
        if (configuration.Length > 128 || !System.Text.RegularExpressions.Regex.IsMatch(configuration, @"\A[a-zA-Z0-9_][a-zA-Z0-9_. -]*\z") ||
            targetFramework.Length > 128 || (targetFramework.Length > 0 && !System.Text.RegularExpressions.Regex.IsMatch(targetFramework, @"\A[a-zA-Z0-9][a-zA-Z0-9.+-]*\z")))
            throw new InvalidOperationException("Invalid project configuration or target framework");
        var requestedContext = (request.Project, configuration, targetFramework);
        if (project == null || projectContext != requestedContext)
        {
            project = null;
            workspace?.Dispose();
            var properties = new Dictionary<string, string> { ["DesignTimeBuild"] = "true", ["BuildProjectReferences"] = "false", ["Configuration"] = configuration };
            if (targetFramework.Length > 0) properties["TargetFramework"] = targetFramework;
            workspace = MSBuildWorkspace.Create(properties);
            workspace.RegisterWorkspaceFailedHandler(e => Console.Error.WriteLine(e.Diagnostic.Message));
            project = await workspace.OpenProjectAsync(request.Project);
            projectContext = requestedContext;
        }
        var solution = project.Solution;
        foreach (var overlay in request.Overlays)
        {
            foreach (var id in solution.GetDocumentIdsWithFilePath(overlay.Path))
                solution = solution.WithDocumentText(id, SourceText.From(overlay.Text));
        }
        var current = solution.GetProject(project.Id)!;
        var document = current.AddDocument("__DotBlazeCompletion.cs", SourceText.From(request.Source));
        var routes = await Routes.Query(document, request.Position, request.Operation);
        if (routes != null)
        {
            Console.WriteLine(JsonSerializer.Serialize(new { id = request.Id, items = routes }, json));
            continue;
        }
        if (request.Operation != "completion")
        {
            var semanticItems = await Semantics.Query(document, request.Position, request.Operation, request.NewName);
            Console.WriteLine(JsonSerializer.Serialize(new { id = request.Id, items = semanticItems }, json));
            continue;
        }
        var service = CompletionService.GetService(document) ?? throw new InvalidOperationException("C# completion service unavailable");
        var completions = await service.GetCompletionsAsync(document, request.Position);
        var items = new List<object>();
        if (completions != null)
        {
            foreach (var item in completions.ItemsList)
            {
                var change = await service.GetChangeAsync(document, item);
                // Only a single in-expression edit can be mapped safely back into Blade.
                if (change.TextChanges.Length != 1) continue;
                var edit = change.TextChanges[0];
                items.Add(new { label = item.DisplayText, insertText = edit.NewText, start = edit.Span.Start,
                    length = edit.Span.Length, tags = item.Tags, sortText = item.SortText, filterText = item.FilterText });
            }
        }
        Console.WriteLine(JsonSerializer.Serialize(new { id = request.Id, items }, json));
    }
    catch (Exception error)
    {
        Console.Error.WriteLine(error);
        Console.WriteLine(JsonSerializer.Serialize(new { id = request?.Id, error = error.Message }, json));
    }
}

workspace?.Dispose();

record Overlay(string Path, string Text);
record Request(int Id, string Project, string Source, int Position, Overlay[] Overlays, string Operation = "completion", string? NewName = null, string? Configuration = null, string? TargetFramework = null);
