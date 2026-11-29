'use strict';

// shortcut: literal references only, use compiler metadata for dynamic/package-renderer navigation later.
function references(text) {
  const visible = text.replace(/\{\{--[\s\S]*?(?:--\}\}|$)|<!--[\s\S]*?(?:-->|$)|(?<![\w@])@verbatim\b[\s\S]*?(?:@endverbatim\b|$)|@@\w+/g,
    match => ' '.repeat(match.length));
  const results = [];
  const views = /(?<![\w@])@(?:extends|include|includeIf)\s*\(\s*(['"])([^'"\r\n]+)\1\s*(?=[,)])/g;
  for (const match of visible.matchAll(views)) {
    const start = match.index + match[0].indexOf(match[1]) + 1;
    results.push({ start, end: start + match[2].length, name: match[2], component: false });
  }
  for (const match of visible.matchAll(/<\/?x-([A-Za-z0-9_.:-]+)(?=[\s/>])/g)) {
    if (match[1] === 'slot' || match[1].startsWith('slot:')) continue;
    const start = match.index + match[0].indexOf('x-') + 2;
    results.push({ start, end: start + match[1].length, name: match[1], component: true });
  }
  return results;
}

function viewPath(name, component = false) {
  const parts = name.split('::');
  if (parts.length > 2) return undefined;
  const view = parts.at(-1);
  const segments = view.split(/[./]/);
  // Never navigate outside the application's views, including via URI or glob metacharacters.
  if (segments.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) return undefined;
  const prefix = [];
  if (parts.length === 2) {
    if (!/^[A-Za-z0-9_-]+$/.test(parts[0])) return undefined;
    prefix.push('vendor', parts[0]);
  }
  if (component) prefix.push('components');
  return [...prefix, ...segments].join('/');
}

module.exports = { references, viewPath };
