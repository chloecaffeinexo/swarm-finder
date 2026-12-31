// Bundle the shared API modules without installing a separate build dependency.
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function bundleCloudflareWorker(deployment) {
  const modules = new Map();
  const active = new Set();

  function load(file) {
    file = resolve(file);
    if (modules.has(file)) return;
    if (active.has(file)) throw new Error('Cyclic worker module dependency');
    active.add(file);
    let source = readFileSync(file, 'utf8');
    const imports = [];
    source = source.replace(/^import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]\s*;/gm, (_, names, spec) => {
      let target;
      if (spec === 'node:crypto') target = 'node:crypto';
      else if (spec.startsWith('.')) {
        target = resolve(dirname(file), spec);
        const rel = relative(ROOT, target);
        if (rel.startsWith('..' + sep) || rel === '..') throw new Error('Worker dependency outside project');
        load(target);
      } else throw new Error(`Unsupported worker import: ${spec}`);
      const bindings = names.split(',').map(x => x.trim()).filter(Boolean).map(x => {
        const [name, alias = name] = x.split(/\s+as\s+/);
        return alias === name ? name : `${name}: ${alias}`;
      });
      imports.push(`const { ${bindings.join(', ')} } = load(${JSON.stringify(target === 'node:crypto' ? target : relative(ROOT, target).split(sep).join('/'))});`);
      return '';
    });
    const exported = [];
    source = source.replace(/^export\s+(async\s+function|function|class|const|let)\s+([A-Za-z_$][\w$]*)/gm,
      (_, kind, name) => {
        exported.push(name);
        return `${kind} ${name}`;
      });
    if (/^\s*(?:export|import)\s/m.test(source) || source.includes('import.meta')) {
      throw new Error(`Unsupported module syntax in ${relative(ROOT, file)}`);
    }
    const id = relative(ROOT, file).split(sep).join('/');
    modules.set(file, `${JSON.stringify(id)}: function(load) {\n${imports.join('\n')}\n${source}\nreturn { ${exported.join(', ')} };\n}`);
    active.delete(file);
  }

  const entry = resolve(ROOT, 'lib/hosting/cloudflare-worker.mjs');
  load(entry);
  return `// Cloudflare Pages API for saved Swarm Finder data.
import { createHash } from 'node:crypto';
const modules = {
${[...modules.values()].join(',\n')}
};
const cache = Object.create(null);
cache['node:crypto'] = { createHash };
function load(id) {
  if (!Object.prototype.hasOwnProperty.call(cache, id)) {
    if (!Object.prototype.hasOwnProperty.call(modules, id)) throw new Error('Unknown worker module');
    cache[id] = modules[id](load);
  }
  return cache[id];
}
export default load('lib/hosting/cloudflare-worker.mjs').createCloudflareWorker(${JSON.stringify(deployment)});
`;
}
