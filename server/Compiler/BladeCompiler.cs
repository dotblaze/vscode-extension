// Blade templates for DotBlaze: translates resources/views/**/*.blade.html into Razor (.cshtml) at build time.
//
// This one file is used twice:
//  - compiled into DotBlaze (DOTBLAZE_RUNTIME is defined) so the tests can call BladeCompiler directly;
//  - compiled by MSBuild's RoslynCodeTaskFactory from build/DotBlaze.targets, which also includes the
//    DotBlazeCompileBlade task at the bottom of this file.
// It therefore sticks to APIs available in netstandard2.0.
#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace DotBlaze.Build
{
    /// <summary>A syntax error in a Blade template, with its 1-based line and column.</summary>
#if DOTBLAZE_RUNTIME
    internal
#else
    public
#endif
    sealed class BladeException : Exception
    {
        public BladeException(string message, int line, int column) : base(message) { Line = line; Column = column; }
        public int Line { get; }
        public int Column { get; }
    }

    /// <summary>
    /// Translates Blade syntax into Razor that runs on <c>DotBlazePage</c>. Expressions stay C#. Line numbers are kept,
    /// so a compile error in the generated view points at the same line of the .blade.html file.
    /// </summary>
#if DOTBLAZE_RUNTIME
    internal
#else
    public
#endif
    sealed class BladeCompiler
    {
        sealed class Block
        {
            public Block(string kind, int at) { Kind = kind; At = at; }
            public string Kind;
            public int At;
            public int Id;
            public string Name = "";
            public bool CaseOpen;
            public bool EmptySeen;
        }

        // Blocks that @else can continue.
        static readonly HashSet<string> Conditionals = new HashSet<string>
            { "if", "unless", "isset", "empty", "auth", "guest", "can", "cannot", "env", "production" };

        static readonly HashSet<string> Loops = new HashSet<string> { "foreach", "forelse", "for", "while" };

        // Razor directives passed through unchanged when they start a line.
        static readonly HashSet<string> RazorDirectives = new HashSet<string>
            { "model", "using", "inject", "inherits", "addTagHelper", "removeTagHelper", "tagHelperPrefix", "namespace", "attribute", "implements" };

        static readonly Regex SectionEnd = new Regex(@"(?<![\w@])@(endsection|stop|show|overwrite|append)\b");

        readonly string src;
        readonly string viewPath;
        readonly StringBuilder o = new StringBuilder();
        readonly List<Block> blocks = new List<Block>();
        int pos;
        int ids;
        bool extends;
        bool layout;

        BladeCompiler(string source, string viewPath)
        {
            src = source.Replace("\r\n", "\n");
            this.viewPath = viewPath;
        }

        /// <summary>Translate a Blade template to Razor. <paramref name="viewPath"/> (e.g. resources/views/post/Show.cshtml) keys @once blocks.</summary>
        public static string Compile(string source, string viewPath = "view") => new BladeCompiler(source, viewPath).Run();

        /// <summary>Validate without throwing or emitting files. Returns the first strict compiler error with original UTF-16 offsets.</summary>
        public static (int Start, int Length, string Message)? Validate(string source, string viewPath = "view")
        {
            try { Compile(source, viewPath); return null; }
            catch (BladeException error)
            {
                var start = 0;
                for (var line = 1; line < error.Line && start < source.Length; line++)
                {
                    var newline = source.IndexOf('\n', start);
                    start = newline < 0 ? source.Length : newline + 1;
                }
                start = Math.Min(source.Length, start + Math.Max(0, error.Column - 1));
                return (start, start < source.Length ? 1 : 0, error.Message);
            }
        }

        string Run()
        {
            while (pos < src.Length)
            {
                var c = src[pos];
                if (c == '{' && At("{{--")) Comment();
                else if (c == '{' && At("{{")) Echo("}}", raw: false);
                else if (c == '{' && At("{!!")) Echo("!!}", raw: true);
                else if (c == '@') Directive();
                else { Text(c); pos++; }
            }

            if (blocks.Count > 0)
            {
                var open = blocks[blocks.Count - 1];
                throw Error($"@{open.Kind} is never closed (expected @{EndOf(open.Kind)})." + Hint(EndOf(open.Kind)), open.At);
            }

            // Blade semantics: a view without @extends has no layout, even if _ViewStart sets one.
            if (!extends) o.Append("@{ Layout = null; }");
            // A view that uses @yield is a layout: content outside the child's sections, and sections it does not
            // yield, are ignored instead of failing the render as they would in Razor.
            if (layout) o.Append("@{ Blade.AsLayout(); }");
            return o.ToString();
        }

        bool At(string s) => string.CompareOrdinal(src, pos, s, 0, s.Length) == 0;

        void Text(char c)
        {
            if (Top is { Kind: "switch", CaseOpen: false } && !char.IsWhiteSpace(c))
                throw Error("Only @case and @default may appear directly inside @switch.", pos);
            o.Append(c == '@' ? "@@" : c.ToString());
        }

        Block? Top => blocks.Count == 0 ? null : blocks[blocks.Count - 1];

        void Comment()
        {
            var end = src.IndexOf("--}}", pos + 4, StringComparison.Ordinal);
            if (end < 0) throw Error("Unclosed comment: expected --}}.", pos);
            // Keep the line breaks so line numbers still match.
            for (var i = pos; i < end; i++) if (src[i] == '\n') o.Append('\n');
            pos = end + 4;
        }

        void Echo(string close, bool raw)
        {
            var start = pos;
            var open = raw ? 3 : 2;
            var end = FindClose(pos + open, close);
            if (end < 0) throw Error($"Unclosed echo: expected {close}.", start);
            var expr = src.Substring(pos + open, end - pos - open).Trim();
            if (expr.Length == 0) throw Error("Empty echo.", start);
            o.Append(raw ? "@(Blade.Raw(" + Expr(expr) + "))" : "@(" + Expr(expr) + ")");
            pos = end + close.Length;
        }

        void Directive()
        {
            var at = pos;
            // @@ escapes a directive: @@if prints @if.
            if (At("@@")) { o.Append("@@"); pos += 2; return; }
            // @{{ ... }} prints the braces for a JavaScript framework.
            if (At("@{{")) { o.Append("{{"); pos += 3; return; }

            var nameStart = pos + 1;
            var nameEnd = nameStart;
            while (nameEnd < src.Length && IsWord(src[nameEnd])) nameEnd++;
            // Like Blade, an @ right after a letter (an email address) or without a name is plain text.
            if (nameEnd == nameStart || char.IsDigit(src[nameStart]) || (at > 0 && IsWord(src[at - 1])))
            {
                Text('@');
                pos++;
                return;
            }

            var name = src.Substring(nameStart, nameEnd - nameStart);
            pos = nameEnd;
            if (!Handle(name, at))
            {
                // Unknown directive (e.g. Alpine's @click): plain text.
                pos = at;
                Text('@');
                pos++;
            }
        }

        /// <summary>The (...) after a directive, or null if there is none. Only consumed when present.</summary>
        string? Args()
        {
            var i = pos;
            while (i < src.Length && (src[i] == ' ' || src[i] == '\t')) i++;
            if (i >= src.Length || src[i] != '(') return null;
            var close = FindClose(i + 1, ")");
            if (close < 0) throw Error("Unbalanced parentheses.", i);
            pos = close + 1;
            return src.Substring(i + 1, close - i - 1);
        }

        string Required(string name, int at)
        {
            var args = Args();
            if (args == null || args.Trim().Length == 0) throw Error($"@{name} needs arguments: @{name}(...).", at);
            return args.Trim();
        }

        bool Handle(string name, int at)
        {
            switch (name)
            {
                // Conditionals
                case "if": Open("if", at, "@if (" + Expr(Required(name, at)) + ") {<text>"); return true;
                case "elseif":
                    {
                        var args = Required(name, at);
                        Expect(at, "@elseif", "if");
                        o.Append("</text>} else if (" + Expr(args) + ") {<text>");
                        return true;
                    }
                case "else":
                    if (Top == null || !Conditionals.Contains(Top.Kind)) throw Error("@else without an open @if.", at);
                    o.Append("</text>} else {<text>");
                    return true;
                case "unless": Open(name, at, "@if (!(" + Expr(Required(name, at)) + ")) {<text>"); return true;
                case "isset": Open(name, at, "@if ((" + Expr(Required(name, at)) + ") is not null) {<text>"); return true;
                case "empty":
                    {
                        var args = Args();
                        if (args != null) { Open(name, at, "@if (Blade.IsEmpty(" + Expr(args) + ")) {<text>"); return true; }
                        // @empty inside @forelse.
                        if (Top is not { Kind: "forelse", EmptySeen: false } loop) return false;
                        loop.EmptySeen = true;
                        o.Append("</text>}@if (__bladeEmpty" + loop.Id + ") {<text>");
                        return true;
                    }
                case "auth": NoGuard(name, at); Open(name, at, "@if (global::DotBlaze.Auth.Check()) {<text>"); return true;
                case "guest": NoGuard(name, at); Open(name, at, "@if (global::DotBlaze.Auth.Guest()) {<text>"); return true;
                case "can": Open(name, at, "@if (await Can(" + Expr(Required(name, at)) + ")) {<text>"); return true;
                case "cannot": Open(name, at, "@if (await Cannot(" + Expr(Required(name, at)) + ")) {<text>"); return true;
                case "elsecan":
                case "elsecannot":
                    {
                        var args = Required(name, at);
                        Expect(at, "@" + name, "can", "cannot");
                        o.Append("</text>} else if (await " + (name == "elsecan" ? "Can(" : "Cannot(") + Expr(args) + ")) {<text>");
                        return true;
                    }
                case "env": Open(name, at, "@if (Blade.Env(" + Expr(Required(name, at)) + ")) {<text>"); return true;
                case "production": Open(name, at, "@if (Blade.Env(\"production\")) {<text>"); return true;
                case "error":
                    {
                        var args = Args();
                        if (args == null) return false;
                        Open(name, at, "@foreach (var message in Blade.ErrorFor(" + Expr(args) + ")) {<text>");
                        return true;
                    }

                case "endif": Close(at, "if"); return true;
                case "endunless":
                case "endisset":
                case "endempty":
                case "endauth":
                case "endguest":
                case "endcan":
                case "endcannot":
                case "endenv":
                case "endproduction":
                case "enderror":
                case "endforeach":
                case "endforelse":
                case "endfor":
                case "endwhile":
                case "endonce":
                    Close(at, name.Substring(3));
                    return true;

                // Loops
                case "foreach":
                    {
                        var (decl, items) = ForeachParts(Required(name, at), at);
                        Open(name, at, "@foreach (" + decl + " in Blade.Each(" + items + ")) {<text>");
                        return true;
                    }
                case "forelse":
                    {
                        var (decl, items) = ForeachParts(Required(name, at), at);
                        var block = Open(name, at, "");
                        block.Id = ++ids;
                        o.Append("@{ var __bladeEmpty" + block.Id + " = true; }@foreach (" + decl + " in Blade.Each(" + items + ")) { __bladeEmpty"
                                 + block.Id + " = false; <text>");
                        return true;
                    }
                case "for": Open(name, at, "@for (" + Expr(Required(name, at)) + ") {<text>"); return true;
                case "while": Open(name, at, "@while (" + Expr(Required(name, at)) + ") {<text>"); return true;
                case "break":
                case "continue":
                    {
                        var args = Args();
                        if (args == null && name == "break" && Top is { Kind: "switch", CaseOpen: true } sw)
                        {
                            sw.CaseOpen = false;
                            o.Append("</text> break;");
                            return true;
                        }
                        if (!blocks.Exists(b => Loops.Contains(b.Kind))) throw Error($"@{name} outside a loop.", at);
                        o.Append(args == null ? "@{ " + name + "; }" : "@if (" + Expr(args) + ") { " + name + "; }");
                        return true;
                    }

                // Switch
                case "switch": Open(name, at, "@switch (" + Expr(Required(name, at)) + ") {"); return true;
                case "case":
                case "default":
                    {
                        var value = name == "case" ? Required(name, at) : null;
                        var sw = Expect(at, "@" + name, "switch");
                        if (sw.CaseOpen) o.Append("</text> break; ");
                        o.Append(value == null ? "default: <text>" : "case " + Expr(value) + ": <text>");
                        sw.CaseOpen = true;
                        return true;
                    }
                case "endswitch":
                    {
                        var sw = Expect(at, "@endswitch", "switch");
                        if (sw.CaseOpen) o.Append("</text> break; ");
                        o.Append('}');
                        blocks.RemoveAt(blocks.Count - 1);
                        return true;
                    }

                // Layouts
                case "extends":
                    if (blocks.Count > 0) throw Error("@extends must not be inside a block.", at);
                    o.Append("@{ Layout = " + ViewName(Required(name, at)) + "; }");
                    extends = true;
                    return true;
                case "section":
                    {
                        var parts = Split(Required(name, at), 2);
                        var section = SectionName(parts[0], at);
                        if (blocks.Count > 0) throw Error("@section must not be inside a block.", at);
                        if (parts.Count == 2)
                        {
                            o.Append("@section " + section + " {@(" + Expr(parts[1]) + ")}");
                            return true;
                        }
                        var end = SectionEnd.Match(src, pos);
                        if (!end.Success) throw Error("@section is never closed (expected @endsection or @show).", at);
                        if (end.Groups[1].Value == "show")
                        {
                            // A section with default content in a layout: the child's section replaces it.
                            layout = true;
                            Open("show", at, "@if (Blade.HasSection(\"" + section + "\")) {<text>@(await Blade.Yield(\"" + section
                                             + "\"))</text>} else {<text>");
                        }
                        else Open(name, at, "@section " + section + " {");
                        return true;
                    }
                case "endsection":
                case "stop":
                case "overwrite":
                case "append":
                    Expect(at, "@" + name, "section");
                    blocks.RemoveAt(blocks.Count - 1);
                    o.Append('}');
                    return true;
                case "show":
                    Close(at, "show");
                    return true;
                case "yield":
                    {
                        var parts = Split(Required(name, at), 2);
                        var section = SectionName(parts[0], at);
                        layout = true;
                        o.Append("@(await Blade.Yield(\"" + section + "\"" + (parts.Count == 2 ? ", " + Expr(parts[1]) : "") + "))");
                        return true;
                    }

                // Includes
                case "include":
                    {
                        var parts = Split(Required(name, at), 2);
                        o.Append("@(" + Partial(parts, 0) + ")");
                        return true;
                    }
                case "includeIf":
                    {
                        var parts = Split(Required(name, at), 2);
                        o.Append("@(await Blade.IncludeIf(Html, " + ViewName(parts[0]) + (parts.Count == 2 ? ", " + Expr(parts[1]) : "") + "))");
                        return true;
                    }
                case "includeWhen":
                case "includeUnless":
                    {
                        var parts = Split(Required(name, at), 3);
                        if (parts.Count < 2) throw Error($"@{name} needs a condition and a view: @{name}(condition, \"view\").", at);
                        var condition = name == "includeWhen" ? Expr(parts[0]) : "!(" + Expr(parts[0]) + ")";
                        o.Append("@if (" + condition + ") {<text>@(" + Partial(parts, 1) + ")</text>}");
                        return true;
                    }

                // Stacks
                case "push":
                case "prepend":
                    {
                        var block = Open(name, at, "@{ Blade.BeginPush(); }");
                        block.Name = Literal(Required(name, at), at, "stack name");
                        return true;
                    }
                case "endpush":
                case "endprepend":
                    {
                        var block = Close(at, name.Substring(3), emit: false);
                        o.Append("@{ Blade.EndPush(" + Quote(block.Name) + (block.Kind == "prepend" ? ", prepend: true" : "") + "); }");
                        return true;
                    }
                case "stack": o.Append("@(Blade.Stack(" + Quote(Literal(Required(name, at), at, "stack name")) + "))"); return true;
                case "once":
                    {
                        var block = Open(name, at, "");
                        block.Id = ++ids;
                        o.Append("@if (Blade.Once(" + Quote(viewPath + "#" + block.Id) + ")) {<text>");
                        return true;
                    }

                // Raw C# and raw text
                case "csharp":
                // Blade's name, kept so views written for Laravel habits still compile.
                case "php":
                    {
                        var args = Args();
                        if (args != null) { o.Append("@{ " + args + "; }"); return true; }
                        var close = "@end" + name;
                        var end = src.IndexOf(close, pos, StringComparison.Ordinal);
                        if (end < 0) throw Error($"@{name} is never closed (expected {close}).", at);
                        o.Append("@{" + src.Substring(pos, end - pos) + "}");
                        pos = end + close.Length;
                        return true;
                    }
                case "verbatim":
                    {
                        var end = src.IndexOf("@endverbatim", pos, StringComparison.Ordinal);
                        if (end < 0) throw Error("@verbatim is never closed (expected @endverbatim).", at);
                        o.Append(src.Substring(pos, end - pos).Replace("@", "@@"));
                        pos = end + "@endverbatim".Length;
                        return true;
                    }

                // Forms and helpers
                case "csrf": o.Append("@(Csrf())"); return true;
                case "method": o.Append("@(Method(" + Expr(Required(name, at)) + "))"); return true;
                case "json": o.Append("@(Blade.Json(" + Expr(Required(name, at)) + "))"); return true;
                case "lang": o.Append("@(global::DotBlaze.Support.Functions.__(" + Expr(Required(name, at)) + "))"); return true;
                case "choice": o.Append("@(global::DotBlaze.Support.Functions.TransChoice(" + Expr(Required(name, at)) + "))"); return true;
                case "checked":
                case "selected":
                case "disabled":
                case "readonly":
                case "required":
                    {
                        // Without arguments (@disabled alone) it is not Blade's directive: leave it alone.
                        var args = Args();
                        if (args == null) return false;
                        o.Append(name + "=\"@(" + Expr(args) + ")\"");
                        return true;
                    }
                case "class":
                case "style":
                    {
                        var args = Args();
                        if (args == null) return false;
                        o.Append(name + "=\"@(Blade." + (name == "class" ? "Class(" : "Style(") + Expr(args) + "))\"");
                        return true;
                    }

                default:
                    if (RazorDirectives.Contains(name) && StartsLine(at))
                    {
                        // @model, @using, @inject, ...: Razor's own directives, copied as they are.
                        var end = src.IndexOf('\n', pos);
                        if (end < 0) end = src.Length;
                        o.Append('@').Append(name).Append(src, pos, end - pos);
                        pos = end;
                        return true;
                    }
                    return false;
            }
        }

        string Partial(List<string> parts, int first) =>
            "await Html.PartialAsync(" + ViewName(parts[first]) + (parts.Count > first + 1 ? ", " + Expr(parts[first + 1]) : "") + ")";

        void NoGuard(string name, int at)
        {
            if (Args() != null) throw Error($"@{name} does not take a guard in DotBlaze.", at);
        }

        Block Open(string kind, int at, string code)
        {
            var block = new Block(kind, at);
            blocks.Add(block);
            o.Append(code);
            return block;
        }

        Block Expect(int at, string directive, params string[] kinds)
        {
            var top = Top;
            if (top == null || Array.IndexOf(kinds, top.Kind) < 0)
                throw Error(top == null
                    ? $"{directive} without an open @{kinds[0]}." + Hint(kinds[0])
                    : $"{directive} found, but @{top.Kind} (line {LineOf(top.At)}) is still open.", at);
            return top;
        }

        Block Close(int at, string kind, bool emit = true)
        {
            var block = Expect(at, "@end" + (kind == "show" ? "section" : kind), kind);
            blocks.RemoveAt(blocks.Count - 1);
            if (kind == "forelse" && !block.EmptySeen) o.Append("</text>}");
            else if (emit) o.Append("</text>}");
            return block;
        }

        /// <summary>A hint when the directive appears right after a letter, where it is plain text (like an email address).</summary>
        string Hint(string directive) => Regex.IsMatch(src, @"\w@" + directive + @"\b")
            ? $" Note: an @ right after a letter or digit is text, so put a space or line break before @{directive}."
            : "";

        static string EndOf(string kind) => kind switch
        {
            "section" => "endsection",
            "show" => "show",
            "switch" => "endswitch",
            _ => "end" + kind,
        };

        bool StartsLine(int at)
        {
            for (var i = at - 1; i >= 0 && src[i] != '\n'; i--)
                if (src[i] != ' ' && src[i] != '\t') return false;
            return true;
        }

        (string Declaration, string Items) ForeachParts(string args, int at)
        {
            var i = FindKeyword(args, "in");
            if (i < 0)
            {
                var hint = FindKeyword(args, "as") >= 0 ? " Use C# syntax: @foreach (var user in users)." : "";
                throw Error("@foreach needs \"declaration in items\"." + hint, at);
            }
            return (args.Substring(0, i).Trim(), Expr(args.Substring(i + 2).Trim()));
        }

        /// <summary>Position of a top-level keyword surrounded by whitespace, or -1.</summary>
        static int FindKeyword(string s, string keyword)
        {
            var depth = 0;
            for (var i = 0; i < s.Length; i++)
            {
                var c = s[i];
                if (c == '"' || c == '\'') { i = SkipString(s, i) - 1; continue; }
                if (c == '(' || c == '[' || c == '{') depth++;
                else if (c == ')' || c == ']' || c == '}') depth--;
                else if (depth == 0 && i > 0 && char.IsWhiteSpace(s[i - 1]) && string.CompareOrdinal(s, i, keyword, 0, keyword.Length) == 0
                         && i + keyword.Length < s.Length && char.IsWhiteSpace(s[i + keyword.Length]))
                    return i;
            }
            return -1;
        }

        /// <summary>Split arguments at top-level commas into at most <paramref name="max"/> parts.</summary>
        static List<string> Split(string args, int max)
        {
            var parts = new List<string>();
            var depth = 0;
            var start = 0;
            for (var i = 0; i < args.Length && parts.Count < max - 1; i++)
            {
                var c = args[i];
                if (c == '"' || c == '\'') { i = SkipString(args, i) - 1; continue; }
                if (c == '(' || c == '[' || c == '{') depth++;
                else if (c == ')' || c == ']' || c == '}') depth--;
                else if (c == ',' && depth == 0) { parts.Add(args.Substring(start, i - start).Trim()); start = i + 1; }
            }
            parts.Add(args.Substring(start).Trim());
            return parts;
        }

        /// <summary>Index of <paramref name="close"/> at nesting depth 0 from <paramref name="from"/>, skipping strings; -1 if none.</summary>
        int FindClose(int from, string close)
        {
            var depth = 0;
            for (var i = from; i < src.Length; i++)
            {
                var c = src[i];
                if (c == '"' || c == '\'') { i = SkipString(src, i) - 1; continue; }
                if (depth == 0 && string.CompareOrdinal(src, i, close, 0, close.Length) == 0) return i;
                if (c == '(' || c == '[' || c == '{') depth++;
                else if ((c == ')' || c == ']' || c == '}') && depth > 0) depth--;
            }
            return -1;
        }

        /// <summary>Index just after the string or char literal starting at <paramref name="i"/>.</summary>
        static int SkipString(string s, int i)
        {
            var quote = s[i];
            if (quote == '"' && string.CompareOrdinal(s, i, "\"\"\"", 0, 3) == 0)
            {
                var end = s.IndexOf("\"\"\"", i + 3, StringComparison.Ordinal);
                return end < 0 ? s.Length : end + 3;
            }
            var verbatim = quote == '"' && i > 0 && (s[i - 1] == '@' || (i > 1 && s[i - 1] == '$' && s[i - 2] == '@'));
            for (var j = i + 1; j < s.Length; j++)
            {
                if (s[j] == '\n' && quote == '\'') return i + 1; // an apostrophe in text, not a literal
                if (!verbatim && s[j] == '\\') { j++; continue; }
                if (s[j] == quote)
                {
                    if (verbatim && j + 1 < s.Length && s[j + 1] == quote) { j++; continue; }
                    return j + 1;
                }
            }
            return s.Length;
        }

        /// <summary>
        /// A C# expression, with Blade-style single-quoted strings ('layouts.app') turned into C# strings. Char literals ('a', '\n') stay.
        /// </summary>
        static string Expr(string expr)
        {
            if (expr.IndexOf('\'') < 0) return expr;
            var sb = new StringBuilder();
            for (var i = 0; i < expr.Length; i++)
            {
                var c = expr[i];
                if (c != '"' && c != '\'') { sb.Append(c); continue; }
                var end = SkipString(expr, i);
                var literal = expr.Substring(i, end - i);
                if (c == '\'' && literal.Length >= 2 && literal[literal.Length - 1] == '\'' && !IsCharLiteral(literal))
                    literal = Quote(Unescape(literal.Substring(1, literal.Length - 2)));
                sb.Append(literal);
                i = end - 1;
            }
            return sb.ToString();
        }

        static bool IsCharLiteral(string literal)
        {
            var body = literal.Substring(1, literal.Length - 2);
            return body.Length == 1 || (body.Length >= 2 && body[0] == '\\' && (body.Length == 2 || body[1] == 'u' || body[1] == 'x' || body[1] == 'U'));
        }

        static string Unescape(string body) => body.Replace("\\'", "'").Replace("\\\\", "\\");

        static string Quote(string value) => "\"" + value.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";

        /// <summary>The value of a string literal argument ('name' or "name").</summary>
        string Literal(string arg, int at, string what)
        {
            var value = TryLiteral(arg);
            if (value == null) throw Error($"The {what} must be a string literal, like \"scripts\".", at);
            return value;
        }

        static string? TryLiteral(string arg)
        {
            arg = arg.Trim();
            if (arg.Length < 2) return null;
            var q = arg[0];
            if ((q != '"' && q != '\'') || arg[arg.Length - 1] != q || SkipString(arg, 0) != arg.Length) return null;
            var body = arg.Substring(1, arg.Length - 2);
            return q == '\'' ? Unescape(body) : body.Replace("\\\"", "\"").Replace("\\\\", "\\");
        }

        string SectionName(string arg, int at)
        {
            var name = Literal(arg, at, "section name");
            var sb = new StringBuilder();
            foreach (var c in name) sb.Append(IsWord(c) ? c : '_');
            if (sb.Length == 0 || char.IsDigit(sb[0])) sb.Insert(0, '_');
            return sb.ToString();
        }

        /// <summary>
        /// A view name as Razor expects it: Blade's dots become folders ('layouts.app' → "layouts/app",
        /// 'courier::mail.welcome' → "courier::mail/welcome"). Paths ("/resources/...", "x.cshtml") are kept.
        /// </summary>
        static string ViewName(string arg)
        {
            var literal = TryLiteral(arg);
            if (literal == null) return "global::DotBlaze.BladeRuntime.ViewName(" + Expr(arg) + ")";
            return Quote(BladeViewName(literal));
        }

        public static string BladeViewName(string name)
        {
            if (name.StartsWith("/", StringComparison.Ordinal) || name.StartsWith("~/", StringComparison.Ordinal)
                || name.EndsWith(".cshtml", StringComparison.Ordinal)) return name;
            var ns = name.IndexOf("::", StringComparison.Ordinal);
            return ns < 0 ? name.Replace('.', '/') : name.Substring(0, ns + 2) + name.Substring(ns + 2).Replace('.', '/');
        }

        static bool IsWord(char c) => char.IsLetterOrDigit(c) || c == '_';

        int LineOf(int at)
        {
            var line = 1;
            for (var i = 0; i < at && i < src.Length; i++) if (src[i] == '\n') line++;
            return line;
        }

        BladeException Error(string message, int at)
        {
            var lineStart = at <= 0 ? 0 : src.LastIndexOf('\n', Math.Min(at, src.Length) - 1) + 1;
            return new BladeException(message, LineOf(at), at - lineStart + 1);
        }
    }

#if !DOTBLAZE_RUNTIME
    /// <summary>
    /// MSBuild task: translate each .blade.html file into a .cshtml under <see cref="OutputDirectory"/>. Each output item
    /// has Link metadata (resources/views/post/Show.cshtml) so Razor compiles it at the path the view engine searches.
    /// </summary>
    public class DotBlazeCompileBlade : Microsoft.Build.Utilities.Task
    {
        [Microsoft.Build.Framework.Required] public Microsoft.Build.Framework.ITaskItem[] Sources { get; set; } = new Microsoft.Build.Framework.ITaskItem[0];
        [Microsoft.Build.Framework.Required] public string ProjectDirectory { get; set; } = "";
        [Microsoft.Build.Framework.Required] public string OutputDirectory { get; set; } = "";
        [Microsoft.Build.Framework.Output] public Microsoft.Build.Framework.ITaskItem[] Generated { get; set; } = new Microsoft.Build.Framework.ITaskItem[0];

        public override bool Execute()
        {
            var output = Path.GetFullPath(Path.Combine(ProjectDirectory, OutputDirectory));
            var generated = new List<Microsoft.Build.Framework.ITaskItem>();
            var written = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (var source in Sources)
            {
                var full = source.GetMetadata("FullPath");
                var relative = Relative(full).Replace('\\', '/');
                var target = relative.Substring(0, relative.Length - ".blade.html".Length) + ".cshtml";
                if (File.Exists(Path.Combine(ProjectDirectory, target)))
                {
                    Log.LogError(null, "BLADE002", null, full, 0, 0, 0, 0, $"Both {relative} and {target} exist; keep one of them.");
                    continue;
                }

                string razor;
                try
                {
                    razor = BladeCompiler.Compile(File.ReadAllText(full), target);
                }
                catch (BladeException e)
                {
                    Log.LogError(null, "BLADE001", null, full, e.Line, e.Column, 0, 0, e.Message);
                    continue;
                }

                var path = Path.Combine(output, target.Replace('/', Path.DirectorySeparatorChar));
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                // Only rewrite changed files, so incremental builds stay incremental.
                if (!File.Exists(path) || File.ReadAllText(path) != razor) File.WriteAllText(path, razor);
                written.Add(path);

                var item = new Microsoft.Build.Utilities.TaskItem(path);
                item.SetMetadata("Link", target.Replace('/', Path.DirectorySeparatorChar));
                generated.Add(item);
            }

            // Remove views whose .blade.html file was deleted.
            if (Directory.Exists(output))
                foreach (var stale in Directory.GetFiles(output, "*.cshtml", SearchOption.AllDirectories))
                    if (!written.Contains(stale)) File.Delete(stale);

            Generated = generated.ToArray();
            return !Log.HasLoggedErrors;
        }

        string Relative(string full)
        {
            var root = Path.GetFullPath(ProjectDirectory).TrimEnd('/', '\\') + Path.DirectorySeparatorChar;
            return full.StartsWith(root, StringComparison.OrdinalIgnoreCase) ? full.Substring(root.Length) : Path.GetFileName(full);
        }
    }
#endif
}
