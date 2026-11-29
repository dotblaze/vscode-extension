'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

function contains(root, file) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function applicationRoot(file, workspace) {
  const normalized = file.split(path.sep).join('/');
  const index = normalized.lastIndexOf('/resources/views/');
  if (index < 0) return undefined;
  const root = path.resolve(normalized.slice(0, index));
  return contains(workspace, root) ? root : undefined;
}

async function discoverProjects(root, workspace) {
  const [realRoot, realWorkspace] = await Promise.all([fs.realpath(root), fs.realpath(workspace)]);
  if (!contains(realWorkspace, realRoot)) throw new Error('The application root must be inside its workspace folder.');
  const projects = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    if (!entry.name.toLowerCase().endsWith('.csproj') || !(entry.isFile() || entry.isSymbolicLink())) continue;
    const project = path.join(root, entry.name);
    const realProject = await fs.realpath(project);
    // MSBuild evaluates project code, so symlinks cannot broaden the selected application root.
    if (path.dirname(realProject) !== realRoot || !(await fs.stat(realProject)).isFile()) continue;
    projects.push(project);
  }
  return projects.sort();
}

function validateDimension(value, targetFramework = false) {
  if (typeof value !== 'string') return 'Enter a string.';
  value = value.trim();
  if (!value && targetFramework) return undefined;
  const valid = targetFramework ? /^[a-zA-Z0-9][a-zA-Z0-9.+-]*$/ : /^[a-zA-Z0-9_][a-zA-Z0-9_. -]*$/;
  return value.length <= 128 && valid.test(value) ? undefined : `Enter a valid ${targetFramework ? 'target framework (for example net10.0)' : 'configuration (for example Debug)'}.`;
}

function resolveContext(projects, saved) {
  if (!projects.length) throw new Error('No .csproj was found in the application root.');
  if (saved && !projects.includes(saved.project)) throw new Error('The selected project is no longer in the application root. Run DotBlaze: Select Project Context.');
  if (!saved && projects.length !== 1) throw new Error('Multiple projects were found. Run DotBlaze: Select Project Context.');
  const result = saved || { project: projects[0], configuration: 'Debug', targetFramework: '' };
  if (validateDimension(result.configuration) || validateDimension(result.targetFramework, true)) {
    throw new Error('Invalid saved project context. Run DotBlaze: Select Project Context.');
  }
  return { project: result.project, configuration: result.configuration.trim(), targetFramework: result.targetFramework.trim() };
}

function contextKey(value) {
  return JSON.stringify([value.project, value.configuration, value.targetFramework]);
}

module.exports = { applicationRoot, discoverProjects, validateDimension, resolveContext, contextKey };
