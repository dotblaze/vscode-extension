'use strict';

const { viewPath } = require('./navigation');
const snippets = require('../../snippets/blade.json');

const directives = `model using inject inherits addTagHelper removeTagHelper tagHelperPrefix namespace attribute implements
if elseif else unless isset empty auth guest can cannot elsecan elsecannot env production error
endif endunless endisset endempty endauth endguest endcan endcannot endenv endproduction enderror
foreach forelse for while break continue endforeach endforelse endfor endwhile switch case default endswitch
extends section yield include includeIf includeWhen includeUnless endsection stop overwrite append show
push prepend stack endpush endprepend once endonce csharp endcsharp php endphp verbatim endverbatim
csrf method json lang choice checked selected disabled readonly required class style`.split(/\s+/);

const directiveSnippets = new Map(Object.values(snippets).flatMap(snippet => {
  const body = Array.isArray(snippet.body) ? snippet.body.join('\n') : snippet.body;
  const name = /^@(\w+)/.exec(body)?.[1];
  return name ? [[name, { body, description: snippet.description }]] : [];
}));

function blank(text) { return text.replace(/[^\r\n]/g, ' '); }

// shortcut: lexical projection, not a C# parser; use compiler source maps for semantic completion.
function maskNonHtml(text) {
  return text.replace(/\{\{--[\s\S]*?(?:--\}\}|$)|<!--[\s\S]*?(?:-->|$)|(?<![\w@])@verbatim\b[\s\S]*?(?:@endverbatim\b|$)|@@\w*|@?\{\{[\s\S]*?(?:\}\}|$)|\{!![\s\S]*?(?:!!\}|$)|(?<![\w@])@(csharp|php)\b(?![ \t]*\()[\s\S]*?(?:@end\1\b|$)/g, blank);
}

function context(text, offset) {
  const visible = maskNonHtml(text);
  // Check the character immediately before the cursor, including unfinished regions.
  if (offset > 0 && visible[offset - 1] !== text[offset - 1]) return undefined;
  // Whitespace inside a masked region must also suppress completion.
  if (maskNonHtml(text.slice(0, offset) + '\u0001')[offset] !== '\u0001') return undefined;
  const before = visible.slice(0, offset);
  let match = /(?<![\w@])@(extends|include|includeIf)\s*\(\s*(['"])([^'"\r\n]*)$/.exec(before);
  if (match) return { kind: 'view', prefix: match[3], start: offset - match[3].length };
  match = /<\/?x-([\w.:-]*)$/.exec(before);
  if (match) return { kind: 'component', prefix: match[1], start: offset - match[1].length };
  match = /(?<![\w@])@([A-Za-z]*)$/.exec(before);
  if (match) return { kind: 'directive', prefix: match[1], start: offset - match[0].length };
  if (htmlProjection(text.slice(0, offset) + '\u0001')[offset] !== '\u0001') return undefined;
  return { kind: 'html' };
}

function htmlProjection(text) {
  let visible = maskNonHtml(text);
  const tokens = /(?<![\w@])@(\w+)\b/g;
  for (const match of visible.matchAll(tokens)) {
    if (!directives.includes(match[1])) continue;
    const start = match.index;
    let end = start + match[0].length;
    if (/^(model|using|inject|inherits|addTagHelper|removeTagHelper|tagHelperPrefix|namespace|attribute|implements)$/.test(match[1])) {
      while (end < visible.length && !/[\r\n]/.test(visible[end])) end++;
    } else {
      let open = end;
      while (/[ \t]/.test(visible[open] || '\n')) open++;
      if (visible[open] === '(') {
        let depth = 1;
        end = open + 1;
        while (end < visible.length && depth) {
          const char = visible[end++];
          if (char === '"' || char === "'") {
            while (end < visible.length) {
              const next = visible[end++];
              if (next === '\\') end = Math.min(end + 1, visible.length);
              else if (next === char) break;
            }
          } else if (char === '(') depth++;
          else if (char === ')') depth--;
        }
      }
    }
    visible = visible.slice(0, start) + blank(visible.slice(start, end)) + visible.slice(end);
  }
  return visible;
}

function viewName(relative, component = false) {
  const withoutExtension = relative.replace(/\.(blade\.html|cshtml)$/, '');
  if (withoutExtension === relative) return undefined;
  let parts = withoutExtension.split('/');
  let namespace = '';
  if (parts[0] === 'vendor') {
    if (parts.length < 3) return undefined;
    namespace = parts[1] + '::';
    parts = parts.slice(2);
  }
  if (component) {
    if (parts[0] !== 'components') return undefined;
    parts = parts.slice(1);
  }
  if (parts.at(-1)?.startsWith('_')) return undefined;
  const name = namespace + parts.join('.');
  return viewPath(name, component) === withoutExtension ? name : undefined;
}

module.exports = { directives, directiveSnippets, context, htmlProjection, viewName };
