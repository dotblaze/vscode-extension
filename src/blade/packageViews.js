'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { viewName } = require('./completion');

const prefix = 'tools/dotblaze/views/';
function safeRelative(value) {
  return typeof value === 'string' && value.length > 0 && !value.includes('\\') &&
    !value.includes(':') && !value.startsWith('/') && value.split('/').every(part => part && part !== '.' && part !== '..');
}
function inside(root, file) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

// Read restored files only: never execute package code or evaluate MSBuild for view discovery.
async function packageViews(project, targetFramework = '') {
  try {
    const assets = JSON.parse(await fs.readFile(path.join(path.dirname(project), 'obj/project.assets.json'), 'utf8'));
    if (!assets.project?.restore?.projectPath || path.relative(assets.project.restore.projectPath, project) !== '') return [];
    const frameworks = Object.keys(assets.targets || {}).filter(key => !key.includes('/'));
    const framework = targetFramework || (frameworks.length === 1 ? frameworks[0] : undefined);
    if (!framework || !assets.targets[framework]) return [];
    const views = [];
    for (const key of Object.keys(assets.targets[framework])) {
      const library = assets.libraries?.[key];
      if (library?.type !== 'package' || !safeRelative(library.path) || !Array.isArray(library.files)) continue;
      const files = library.files.filter(file => typeof file === 'string' && file.startsWith(prefix) && safeRelative(file));
      if (!files.length) continue;
      for (const folder of Object.keys(assets.packageFolders || {})) {
        if (!path.isAbsolute(folder)) continue;
        let packageRoot;
        try {
          const cacheRoot = await fs.realpath(folder);
          packageRoot = await fs.realpath(path.join(folder, library.path));
          if (!inside(cacheRoot, packageRoot)) continue;
        } catch { continue; }
        for (const file of files) {
          const relative = file.slice(prefix.length);
          const name = viewName(relative);
          if (!name) continue;
          try {
            const source = await fs.realpath(path.join(packageRoot, file));
            if (!inside(packageRoot, source) || !(await fs.stat(source)).isFile()) continue;
            views.push({ name, component: viewName(relative, true), source });
          } catch { /* A restore in progress may not have extracted this file yet. */ }
        }
        break;
      }
    }
    return views;
  } catch { return []; } // Missing/malformed restore data must not break local completion.
}

module.exports = { packageViews };
