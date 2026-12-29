import assert from 'node:assert/strict';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const modules = ['evaluation-core', 'evaluation-interop'];
const assignment = /^version = "([^"]+)"$/gm;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta)\.(0|[1-9]\d*))?$/;

export function paths(lane, version) {
  assert(modules.includes(lane) || lane === 'all', 'Select a release module');
  assert(typeof version === 'string' && version.length <= 64 && semver.test(version),
    'Expected an unprefixed semantic version');
  return (lane === 'all' ? modules : [lane]).map(name => name + '/build.gradle.kts');
}

function read(path) {
  assert(realpathSync(path) === resolve(path) && lstatSync(path).nlink === 1, 'Unsafe Gradle path');
  return readFileSync(path, 'utf8');
}

// Only the version assignment can differ from the reviewed Gradle script.
export function versioned(path, source, version) {
  const current = [...source.matchAll(assignment)];
  assert(current.length === 1 && semver.test(current[0][1]), 'Ambiguous module version');
  const pinned = read(resolve(import.meta.dirname, '..', path));
  assert.equal(pinned.replace(assignment, current[0][0]), source, 'Re-pin changed Gradle configuration');
  return source.replace(assignment, 'version = "' + version + '"');
}

if (import.meta.main) {
  const { LANE, VERSION, MODE } = process.env;
  const selected = paths(LANE, VERSION);
  for (const path of paths('all', VERSION)) {
    const source = read(path);
    const next = versioned(path, source, VERSION);
    if (!selected.includes(path)) continue;
    if (MODE === 'publish') assert.equal(source, next, 'Unexpected merged version');
    else writeFileSync(path, next);
  }
}
