using System.Text.Json;
using Microsoft.Build.Locator;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Completion;
using Microsoft.CodeAnalysis.MSBuild;
using Microsoft.CodeAnalysis.Text;

MSBuildLocator.RegisterDefaults();
using var workspace = MSBuildWorkspace.Create(new Dictionary<string, string>
{
    ["DesignTimeBuild"] = "true",
    ["BuildProjectReferences"] = "false"
});
using var failures = workspace.RegisterWorkspaceFailedHandler(e => Console.Error.WriteLine(e.Diagnostic.Message));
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
        if (project?.FilePath != request.Project)
        {
            workspace.CloseSolution();
            project = await workspace.OpenProjectAsync(request.Project);
        }
        var solution = project.Solution;
        foreach (var overlay in request.Overlays)
        {
            foreach (var id in solution.GetDocumentIdsWithFilePath(overlay.Path))
                solution = solution.WithDocumentText(id, SourceText.From(overlay.Text));
        }
        var current = solution.GetProject(project.Id)!;
        var document = current.AddDocument("__DotBlazeCompletion.cs", SourceText.From(request.Source));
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

record Overlay(string Path, string Text);
record Request(int Id, string Project, string Source, int Position, Overlay[] Overlays, string Operation = "completion", string? NewName = null);
