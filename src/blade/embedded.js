'use strict';

const { getLanguageService, TokenType } = require('vscode-html-languageservice');
const { TextDocument, getCSSLanguageService } = require('vscode-css-languageservice');
const ts = require('typescript');
const html = getLanguageService();
const css = getCSSLanguageService();

function regionAt(text, offset) {
  const scanner = html.createScanner(text);
  let kind;
  while ((kind = scanner.scan()) !== TokenType.EOS) {
    if (kind !== TokenType.Script && kind !== TokenType.Styles) continue;
    const start = scanner.getTokenOffset();
    const end = scanner.getTokenEnd();
    if (offset < start || offset > end) continue;
    const source = text.slice(start, end);
    // shortcut: pure script/style regions only; compiler-owned hole mappings are required before mixed-language edits.
    if (/\{\{|\{!!|@(?:[A-Za-z_]|\{)/.test(source) || /@verbatim\b/.test(text.slice(0, start))) return undefined;
    const open = text.lastIndexOf('<', start - 1);
    const tag = text.slice(open, start);
    if (/\bsrc\s*=/i.test(tag)) return undefined;
    const type = /\btype\s*=\s*(["'])(.*?)\1/i.exec(tag)?.[2]?.toLowerCase();
    if (type && !(kind === TokenType.Script ? ['module', 'text/javascript', 'application/javascript'].includes(type) : type === 'text/css')) return undefined;
    return { language: kind === TokenType.Script ? 'javascript' : 'css', source, start, end, offset: offset - start };
  }
}

function javascript(source, action) {
  const file = '/__dotblaze_embedded.js';
  const options = { allowJs: true, target: ts.ScriptTarget.Latest, allowNonTsExtensions: true, noResolve: true };
  const service = ts.createLanguageService({
    getCompilationSettings: () => options,
    getScriptFileNames: () => [file], getScriptVersion: () => '1',
    getScriptSnapshot: name => { const content = name === file ? source : ts.sys.readFile(name); return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content); },
    getCurrentDirectory: () => '/', getDefaultLibFileName: opts => ts.getDefaultLibFilePath(opts),
    fileExists: name => name === file || ts.sys.fileExists(name), readFile: ts.sys.readFile, readDirectory: ts.sys.readDirectory
  });
  try { return action(service, file); } finally { service.dispose(); }
}

function completions(region) {
  if (region.language === 'javascript') return javascript(region.source, (service, file) => {
    const values = service.getCompletionsAtPosition(file, region.offset, {});
    return (values?.entries || []).map(item => {
      const span = item.replacementSpan || values.optionalReplacementSpan || { start: region.offset, length: 0 };
      return { label: item.name, text: item.insertText || item.name, start: span.start, end: span.start + span.length };
    });
  });
  const document = TextDocument.create('embedded:///style.css', 'css', 1, region.source);
  return css.doComplete(document, document.positionAt(region.offset), css.parseStylesheet(document)).items.flatMap(item => {
    const edit = item.textEdit;
    if (!edit?.range) return [];
    return [{ label: item.label, text: edit.newText, snippet: item.insertTextFormat === 2,
      start: document.offsetAt(edit.range.start), end: document.offsetAt(edit.range.end) }];
  });
}

module.exports = { regionAt, completions };
