# DotBlaze for VS Code

Initial, locally installable VS Code extension for DotBlaze's `.blade.html` templates. Not published to the Marketplace. The manifest's `dotblaze` publisher is the intended identifier, not a claim that a publisher account has been registered. Licensing and publisher ownership must be resolved before public distribution.

## Features

- Dedicated **DotBlaze Blade** language (`dotblaze-blade`), separate from PHP Blade.
- HTML and C# highlighting using VS Code's built-in grammars: encoded/raw echoes, directive arguments, `@csharp` blocks, and the legacy `@php` alias (also C#).
- Blade comments, escaped directives/echoes and `@verbatim` regions.
- Comment toggling, bracket pairing, directive folding, and `db-` snippets (e.g. `db-foreach`, `db-section`, `db-component`). Use **Insert Snippet** or completion suggestions.
- Emmet HTML mapping and Tailwind language mapping. Install Tailwind CSS IntelliSense separately and use a configured Tailwind project.
- **Autocomplete** for `@` directives (with existing snippets), literal view names in `@extends`, `@include`, `@includeIf`, and anonymous component names after `<x-` or `</x-`. Local vendor namespaces are included. Use **Ctrl+Space** to request suggestions inside strings if your editor settings disable them.
- **HTML completion** for tags, closing tags, attributes and standard attribute values via `vscode-html-languageservice`. Blade/C# regions are masked without changing source positions.
- **Semantic C# completion** powered by a bundled Roslyn service: `Model.` members, inherited members, chained access, local variables and `foreach` variables in common Blade C# regions. Honors `@model`, `@using`, `@inject`, `@inherits` and ancestor `_ViewImports.cshtml`; open C# buffers are overlaid without saving.
- **Click highlights**: selecting a C# symbol highlights its mapped references in the current view (respecting scope); selecting an HTML tag highlights its opening/closing pair.
- **C# hover and navigation**: hover shows Roslyn type/documentation information; F12/Ctrl+click opens source declarations in `.cs` files or mapped local declarations in Blade. Metadata-only NuGet/framework symbols do not open decompiled sources.
- **Signature help** on `(` and `,` shows method/constructor overloads and the active parameter.
- **Local C# rename** (F2) updates mapped local variables within the current view. Invalid names, identifier collisions and unmapped changes are rejected. Member/project-wide rename is not supported.
- **Go to Definition** (F12/Ctrl+click) for literal `@extends`, `@include`, `@includeIf` view names and anonymous `<x-name>` components, including dotted names and local `vendor` overrides.

Navigation checks `.blade.html` and `.cshtml` under the current application's `resources/views`, not other applications in the workspace. Missing views produce no result. Blade navigation and HTML completion do not execute workspace code. The HTML language service and Roslyn service are included in the VSIX.

## C# IntelliSense setup

1. Install the **.NET 10 SDK** on the machine running the extension (including a remote extension host). No separate C# extension is required.
2. Open a **trusted, filesystem-backed workspace** containing the application. There must be exactly one `.csproj` beside `resources/`.
3. Run `dotnet restore` for that project yourself. The extension does not restore packages automatically.
4. Declare a type with `@model` (and `@using`/`_ViewImports.cshtml` as needed), then type `{{ Model. }}` or press **Ctrl+Space** in a C# expression.

The first request loads the project; subsequent requests reuse it. Saved source/project changes invalidate the loaded project. Errors are reported in **Output → DotBlaze C#**. Existing source generators and project references are handled by Roslyn/MSBuild, so **project loading can execute MSBuild tasks and generators**; C# completion is disabled in Restricted Mode and virtual workspaces. Syntax highlighting and Blade/HTML completion remain available there.

## Install locally

Requires Node.js 22+ and the .NET 10 SDK for development/packaging, and VS Code 1.96+ to use. The .NET 10 SDK is also required for C# completion at runtime.

Clone the standalone extension repository:

```sh
git clone https://github.com/dotblaze/vscode-extension.git
cd vscode-extension
npm ci
npm test
npm run package
code --install-extension dotblaze-vscode-0.1.0.vsix
```

Alternatively use **Extensions: Install from VSIX...**. Reload the window after installing. Open a `.blade.html` file: the status bar should say **DotBlaze Blade**. Existing projects that explicitly associate these files with `blade` must change that association:

```json
{
  "files.associations": { "*.blade.html": "dotblaze-blade" },
  "emmet.includeLanguages": { "dotblaze-blade": "html" },
  "tailwindCSS.includeLanguages": { "dotblaze-blade": "html" },
  "[dotblaze-blade]": { "editor.formatOnSave": false }
}
```

These language mappings are also extension defaults. Workspace/user settings can override them. Remove the old `onecentlin.laravel-blade` recommendation for DotBlaze; it can remain installed for actual PHP projects. No Marketplace recommendation is added until this extension is published.

## Project structure

The source layout follows [Laravel's VS Code extension](https://github.com/laravel/vs-code-extension), keeping only directories needed by DotBlaze:

```text
.github/workflows/          CI checks
.vscode/                   Extension Development Host launch configuration
src/
  extension.js             Extension activation and definition provider
  blade/
    navigation.js          Blade reference extraction and safe view paths
    completion.js          Completion contexts, directives and HTML projection
    completionProvider.js  VS Code completion and local view discovery
    csharpProjection.js    Blade C# regions and mapped completion edits
    csharpProvider.js      Trusted project discovery and editor integration
    csharpClient.js        Roslyn process lifecycle and request transport
    semanticProviders.js   Hover, source navigation, highlights, signatures and local rename
  test/
    completion.test.js     Completion contexts, paths and HTML service tests
    navigation.test.js     Unit tests and manifest checks
    editor.js              VS Code integration tests
    grammar.js             TextMate grammar checks
    run-editor.js          Isolated editor test launcher and temporary fixtures
server/                    .NET Roslyn completion service (published to server/dist)
syntaxes/                  DotBlaze TextMate grammar
snippets/                  Blade snippets
blade.configuration.json   Language comments, brackets and folding
package.json               Extension manifest and development scripts
```

The JavaScript extension runs directly from `src/extension.js`. `npm run build:server` publishes the .NET service to `server/dist/`; F5, editor tests and VSIX packaging invoke this build automatically. Tests stay in `src/test/` and are excluded from the VSIX. Laravel-specific PHP and Artisan infrastructure is not included.

## Develop and test

Open this directory in VS Code and press F5 to launch an Extension Development Host.

```sh
npm test
npm run test:csharp
npm run test:editor
npm run package
```

`test:editor` downloads a test VS Code via `@vscode/test-electron` by default. Set `VSCODE_EXECUTABLE_PATH` to use an existing VS Code executable instead. It uses an isolated temporary application, user profile, and extensions directory; it does not install the extension in your normal profile. On headless Linux run `xvfb-run -a npm run test:editor`.

The editor test uses the actual built-in HTML/C# TextMate grammars and checks tokenization, activation, filename association, definition navigation, directive/view/component/HTML/C# completion, language defaults and folding. Unit tests cover reference extraction, completion contexts, HTML/C# projection, trust guards, path safety and manifest wiring. `test:csharp` restores an isolated temporary project and verifies real Roslyn completion, inherited members, locals, chained access and unsaved C# source.

## Deliberate limits

C# editing includes semantic completion, hover, source definition, document highlights, signature help and conservative local-variable rename. It is **not full language-server parity**: C# diagnostics, project-wide references/rename, metadata decompilation, a safe mixed-language formatter and route completion remain unsupported.

The C# projection covers encoded/raw echoes, `@csharp`/`@php` blocks and inline statements, common conditional/loop arguments and local `foreach` scope. It is not the framework compiler: switch/forelse edge cases, interpolated-string expression nesting, custom directives, dynamic models and full Razor semantics are not guaranteed. Requests use the project's default target framework/configuration. Completion edits that extend outside the active mapped C# region are discarded rather than risking template corruption.

Blade view/component completion only discovers local views under the current application's `resources/views`; it does not execute projects or resolve NuGet/custom component renderers. C# completion separately loads the project through MSBuild in trusted workspaces. HTML projection is lexical, not a full C# parser: unusual C# strings and nested mixed-language constructs can confuse its boundaries. It does not provide JavaScript/CSS IntelliSense or custom HTML component attributes.

Navigation is best-effort static lookup, not a Blade/C# parser: dynamic references, conditional includes, Live class/view overrides, custom component renderers and embedded NuGet views are not resolved. Comments/verbatim are excluded, but arbitrary C# strings or script contents may look like references. Folding markers cover multiline directive blocks; inline `@section`/`@csharp` expressions and `@empty` inside `@forelse` are not parsed structurally. A language service is the upgrade path when exact semantic navigation/folding is needed.

Compiler-equivalent C# support still needs the framework's authoritative generated-document/source maps; the current Roslyn integration uses its own partial semantic projection. See the [framework roadmap](https://github.com/dotblaze/framework/blob/1.x/docs/roadmap.md#editor-tooling) for the remaining editor and package-author ecosystem work.
