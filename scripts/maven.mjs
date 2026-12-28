// Stage on the build runner. Repeat validation on the isolated signing runner.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { paths } from './versions.mjs';

const { VERSION: version, LANE: lane } = process.env;
const operation = process.argv[2];
assert(paths(lane, version).includes('evaluation-core/build.gradle.kts'));
assert(operation === 'stage' || operation === 'check');
const stage = operation === 'stage', root = 'evaluation-core';
const modules = [root, root + '-jvm', root + '-linuxarm64', root + '-linuxx64'];
const coordinate = artifact => ({ group: 'com.amplitude', module: artifact, version });
const link = artifact => ({ ...coordinate(artifact), url: '../../' + artifact + '/' + version + '/' + artifact + '-' + version + '.module' });
const hashes = new Map(), linked = new Set();
if (stage) mkdirSync('unsigned');
assert(lstatSync('unsigned').isDirectory());

for (const artifact of modules) {
  const base = artifact + '-' + version;
  const dir = 'staging/com/amplitude/' + artifact + '/' + version;
  const binary = base + (artifact.includes('linux') ? '.klib' : '.jar');
  const files = [binary, base + '-sources.jar', base + '-javadoc.jar', base + '.pom', base + '.module'];
  if (artifact === root) files.push(base + '-kotlin-tooling-metadata.json');
  if (stage) assert.deepEqual(readdirSync(dir).sort(), [...files].sort());
  for (const file of files) {
    const path = (stage ? dir : 'unsigned') + '/' + file;
    const stat = lstatSync(path);
    const limit = /\.(pom|module|json)$/.test(file) ? 256 * 1024 : 64 * 1024 * 1024;
    assert(stat.isFile() && realpathSync(path) === resolve(path) && stat.nlink === 1 &&
      stat.size > 0 && stat.size <= limit, 'Unexpected Maven file ' + path);
    if (stage) copyFileSync(path, 'unsigned/' + file);
    hashes.set(file, createHash('sha256').update(readFileSync('unsigned/' + file)).digest('hex'));
  }
  // KMP platform variants use the root component and link back to its metadata.
  const metadata = JSON.parse(readFileSync('unsigned/' + base + '.module'));
  const { attributes, ...component } = metadata.component;
  assert.deepEqual(component, artifact === root ? coordinate(root) : link(root));
  const payloads = new Set();
  for (const variant of metadata.variants) {
    const target = variant['available-at'];
    if (target) {
      assert(artifact === root && modules.slice(1).includes(target.module));
      assert.deepEqual(target, link(target.module));
      linked.add(target.module);
    }
    for (const { url, sha256 } of variant.files ?? []) {
      assert(hashes.get(url) === sha256 && sha256, 'Mismatched Gradle payload ' + url);
      payloads.add(url);
    }
  }
  assert.deepEqual(payloads, new Set([binary, base + '-sources.jar']));
}
assert.deepEqual(linked, new Set(modules.slice(1)));
assert.deepEqual(readdirSync('unsigned').sort(), [...hashes.keys()].sort());
const tooling = JSON.parse(readFileSync('unsigned/' + root + '-' + version + '-kotlin-tooling-metadata.json'));
assert.deepEqual(tooling.projectTargets.map(t => t.extras?.native?.konanTarget ?? t.platformType).sort(),
  ['common', 'jvm', 'linux_arm64', 'linux_x64']);

execFileSync('java', [resolve(import.meta.dirname, 'CheckMaven.java'), version, ...modules], { stdio: 'inherit' });
if (!stage) {
  const lines = [...hashes].map(([file, hash]) => hash + '  ' + file + '\n');
  writeFileSync('validated.sha256', lines.join(''), { flag: 'wx' });
}
