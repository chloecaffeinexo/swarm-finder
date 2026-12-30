// Editions created by the daily pipeline are immutable and written only into fresh directories.
// Hard links retain every file path while storing identical bytes once.
import {
  chmodSync, constants, copyFileSync, cpSync, linkSync, lstatSync,
  mkdirSync, readdirSync, readFileSync, renameSync,
} from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

const unsupported = new Set(['EXDEV', 'EPERM', 'EACCES', 'EMLINK', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP']);

function tryLink(from, to) {
  try {
    linkSync(from, to);
    return true;
  } catch (e) {
    if (unsupported.has(e.code)) return false;
    throw e;
  }
}

function inspect(dir, rel = '', entries = []) {
  for (const name of readdirSync(join(dir, rel))) {
    const child = rel ? join(rel, name) : name;
    const st = lstatSync(join(dir, child));
    if (st.isDirectory()) {
      entries.push({ rel: child, st, directory: true });
      if (!inspect(dir, child, entries)) return false;
    } else if (st.isFile()) {
      entries.push({ rel: child, st, directory: false });
    } else {
      return false;
    }
  }
  return entries;
}

function regularPath(base, rel) {
  let path = base;
  const parts = rel.split('/');
  for (let i = 0; i < parts.length; i++) {
    path = join(path, parts[i]);
    let st;
    try { st = lstatSync(path); }
    catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
      throw e;
    }
    if (i === parts.length - 1) return st.isFile() ? { path, st } : null;
    if (!st.isDirectory()) return null;
  }
  return null;
}

// Optimisation only: replaces files solely inside the daily run's own fresh staging directory.
export function reusePreviousEditionFiles(stage, previousDirs) {
  const entries = inspect(stage);
  if (!entries) return { reused: 0 };
  const previous = [...new Set(previousDirs.filter(Boolean))].filter(dir => {
    try { return lstatSync(dir).isDirectory(); } catch { return false; }
  });
  let reused = 0;
  for (const { rel, st, directory } of entries) {
    if (directory) continue;
    const target = join(stage, rel);
    let content = null;
    for (const dir of previous) {
      const old = regularPath(dir, rel.split(sep).join('/'));
      if (!old || old.st.size !== st.size || old.st.dev !== st.dev ||
          old.st.mode !== st.mode || old.st.uid !== st.uid || old.st.gid !== st.gid) continue;
      if (old.st.ino === st.ino) break;
      content ??= readFileSync(target);
      if (!content.equals(readFileSync(old.path))) continue;
      const tmp = join(dirname(target), `.share-${randomUUID()}.tmp`);
      if (tryLink(old.path, tmp)) {
        renameSync(tmp, target);
        reused++;
        break;
      }
    }
  }
  return { reused };
}

export function shareEditionInto(source, dest) {
  const root = lstatSync(source);
  const entries = root.isDirectory() ? inspect(source) : false;
  if (!entries) {
    cpSync(source, dest, { recursive: true });
    return;
  }
  mkdirSync(dest, { recursive: true });
  for (const { rel, st, directory } of entries) {
    const from = join(source, rel);
    const to = join(dest, rel);
    if (directory) {
      mkdirSync(to, { recursive: true });
    } else if (!tryLink(from, to)) {
      copyFileSync(from, to, constants.COPYFILE_EXCL);
      chmodSync(to, st.mode & 0o777);
    }
  }
  for (const entry of [...entries].reverse()) {
    if (entry.directory) {
      const to = join(dest, entry.rel);
      chmodSync(to, entry.st.mode & 0o777);
    }
  }
  chmodSync(dest, root.mode & 0o777);
}
