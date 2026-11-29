'use strict';

// Return the end of a C# string/comment so delimiters inside it cannot end a Blade region.
function literalEnd(text, at) {
  if (text.startsWith('//', at)) {
    const end = text.indexOf('\n', at + 2);
    return end < 0 ? text.length : end;
  }
  if (text.startsWith('/*', at)) {
    const end = text.indexOf('*/', at + 2);
    return end < 0 ? text.length : end + 2;
  }
  const match = /^(\$*@?)("{3,}|"|')/.exec(text.slice(at));
  if (!match) return at;
  const quote = match[2];
  const verbatim = match[1].includes('@');
  let end = at + match[0].length;
  while (end < text.length) {
    if (text.startsWith(quote, end)) {
      if (verbatim && text.startsWith('""', end)) { end += 2; continue; }
      return end + quote.length;
    }
    if (!verbatim && quote.length === 1 && text[end] === '\\') end++;
    end++;
  }
  return text.length;
}

function regionEnd(text, start, terminator, parentheses = false) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const literal = literalEnd(text, i);
    if (literal > i) { i = literal - 1; continue; }
    if (parentheses && text[i] === '(') depth++;
    if (text.startsWith(terminator, i)) {
      if (!parentheses || depth-- === 0) return i;
    }
  }
  return text.length;
}

// shortcut: project common Blade C# regions only; use compiler source maps before diagnostics/rename or full directive parity.
function projectCSharp(text, offset, imports = '') {
  const segments = [];
  const metadata = { model: 'dynamic', usings: ['System', 'System.Linq', 'System.Collections.Generic', 'System.Threading.Tasks'], inject: [], inherits: '' };
  let body = '';
  let active;
  const add = (start, end, prefix = '', suffix = '') => {
    body += prefix;
    const segment = { sourceStart: start, sourceEnd: end, generatedStart: body.length };
    segments.push(segment);
    if (offset >= start && offset <= end) active = segment;
    body += text.slice(start, end) + suffix;
  };
  function declaration(name, value) {
    value = value.trim().replace(/;$/, '');
    if (name === 'model') metadata.model = value || 'dynamic';
    if (name === 'using' && value) metadata.usings.push(value);
    if (name === 'inject' && value) metadata.inject.push(value);
    if (name === 'inherits') metadata.inherits = value;
  }
  for (const match of imports.matchAll(/^\s*@(model|using|inject|inherits)\s+([^\r\n]+)/gm)) declaration(match[1], match[2]);
  const blocks = [];
  for (let i = 0; i < text.length;) {
    let skip;
    for (const [open, close] of [['{{--', '--}}'], ['<!--', '-->'], ['@verbatim', '@endverbatim'], ['@{{', '}}']]) {
      if (!text.startsWith(open, i)) continue;
      const end = text.indexOf(close, i + open.length);
      skip = end < 0 ? text.length : end + close.length;
      break;
    }
    if (skip !== undefined) { i = skip; continue; }
    if (text.startsWith('@@', i)) {
      i += /^@@\w*/.exec(text.slice(i))[0].length;
      continue;
    }
    const echo = text.startsWith('{{', i) ? ['{{', '}}'] : text.startsWith('{!!', i) ? ['{!!', '!!}'] : null;
    if (echo) {
      const start = i + echo[0].length;
      const end = regionEnd(text, start, echo[1]);
      add(start, end, '\n_ = (', ');\n');
      i = end + echo[1].length;
      continue;
    }
    const directive = text[i] === '@' && (i === 0 || !/[\w@]/.test(text[i - 1])) ? /^@(\w+)/.exec(text.slice(i)) : null;
    if (!directive) { i++; continue; }
    const name = directive[1];
    i += directive[0].length;
    if (['model', 'using', 'inject', 'inherits'].includes(name)) {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      declaration(name, text.slice(i, stop));
      i = stop;
      continue;
    }
    let open = i;
    while (/\s/.test(text[open] || 'X')) open++;
    if ((name === 'csharp' || name === 'php') && text[open] !== '(') {
      const end = regionEnd(text, i, '@end' + name);
      add(i, end, '\n', '\n');
      i = end + name.length + 4;
      continue;
    }
    if (name.startsWith('end') && blocks.at(-1) === name.slice(3)) {
      blocks.pop(); body += '\n}\n'; continue;
    }
    if (name === 'else' || (name === 'empty' && blocks.at(-1) === 'forelse' && text[open] !== '(')) {
      body += '\n} {\n'; continue;
    }
    if (text[open] !== '(') continue;
    const start = open + 1;
    const end = regionEnd(text, start, ')', true);
    if (['foreach', 'forelse', 'for', 'while', 'if', 'unless', 'elseif'].includes(name)) {
      if (name === 'elseif') body += '\n} else ';
      const keyword = name === 'forelse' ? 'foreach' : name === 'unless' || name === 'elseif' ? 'if' : name;
      add(start, end, `\n${keyword} (`, ') {\n');
      if (name !== 'elseif') blocks.push(name);
    } else if (name === 'csharp' || name === 'php') {
      add(start, end, '\n', ';\n');
    } else if (!['extends', 'include', 'includeIf', 'includeWhen', 'includeUnless', 'section', 'yield', 'push', 'prepend', 'stack'].includes(name)) {
      add(start, end, '\n_ = (', ');\n');
    }
    i = end < text.length ? end + 1 : end;
  }
  if (!active) return undefined;
  // Completion inside strings/comments is left to Roslyn, never inferred from property-name regexes.
  const base = metadata.inherits.replace(/\bTModel\b/g, metadata.model);
  const header = [...new Set(metadata.usings)].map(value => `using ${value};`).join('\n') +
    `\nclass __DotBlazeCompletion${base ? ' : ' + base : ''} {\n` +
    `${base ? '' : metadata.model + ' Model { get; set; } = default!;\n'}` +
    metadata.inject.map(value => `${value} { get; set; } = default!;`).join('\n') +
    '\nasync Task __Render() {\n';
  return {
    source: header + body + '\n' + '}'.repeat(blocks.length) + '\n} }',
    position: header.length + active.generatedStart + offset - active.sourceStart,
    segment: { ...active, generatedStart: header.length + active.generatedStart },
    segments: segments.map(segment => ({ ...segment, generatedStart: header.length + segment.generatedStart }))
  };
}

function sourceEdit(projection, start, length, allSegments = false) {
  const segment = allSegments ? projection.segments.find(segment => start >= segment.generatedStart && start + length <= segment.generatedStart + segment.sourceEnd - segment.sourceStart) : projection.segment;
  if (!segment) return undefined;
  const relative = start - segment.generatedStart;
  if (relative < 0 || length < 0 || relative + length > segment.sourceEnd - segment.sourceStart) return undefined;
  return { start: segment.sourceStart + relative, end: segment.sourceStart + relative + length };
}

module.exports = { projectCSharp, sourceEdit };
