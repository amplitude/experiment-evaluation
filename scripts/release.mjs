import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { paths, versioned } from './versions.mjs';

const env = process.env;
const { bindRelease, requireArtifact, mavenCentralV1 } = await import(env.SDK_PUBLISHER_API);
const { api, validateRequest, openRelease, markPrepared, plan: approvedPlan, verifyMerge, receipt } = bindRelease({
  repository: 'amplitude/experiment-evaluation', repositoryId: 377645942, branch: 'main',
});
const { MODE, SOURCE_SHA, REVISION, RELEASE_PR, PREPARE_RUN_ID, RECEIPT_RUN_ID, GITHUB_RUN_ID,
  LANE, VERSION, SIGNED_ID, DIGEST } = env;
const id = /^[1-9]\d{0,14}$/;
const output = (key, value) => appendFileSync(env.GITHUB_OUTPUT, key + '=' + value + '\n');
const digest = text => createHash('sha256').update(text).digest('hex');
const central = () => mavenCentralV1({ version: VERSION, kotlinToolingMetadata: 'evaluation-core',
  components: ['evaluation-core:jar', 'evaluation-core-jvm:jar', 'evaluation-core-linuxarm64:klib', 'evaluation-core-linuxx64:klib'] });

async function candidate() {
  const selected = paths(LANE, VERSION);
  assert(!await api('/git/ref/tags/' + VERSION, null, true), 'Version already tagged');
  const files = {};
  for (const path of selected) {
    const file = await api('/contents/' + path + '?ref=' + SOURCE_SHA);
    assert(file.type === 'file' && file.encoding === 'base64' && file.path === path);
    const source = Buffer.from(file.content, 'base64').toString('utf8');
    const next = versioned(path, source, VERSION);
    assert(next !== source, 'Selected module already at ' + VERSION);
    files[path] = Buffer.from(next).toString('base64');
  }
  return { sourceSha: SOURCE_SHA, lane: LANE, version: VERSION, files };
}

async function request() {
  await validateRequest();
  if (MODE === 'dry-run' || MODE === 'prepare') {
    assert(SOURCE_SHA === REVISION && !RELEASE_PR && !PREPARE_RUN_ID && !RECEIPT_RUN_ID);
    writeFileSync('candidate.json', JSON.stringify(await candidate()), { flag: 'wx' });
    output('version', VERSION);
    output('lane', LANE);
    return;
  }
  assert(!SOURCE_SHA && !VERSION && !LANE && id.test(RELEASE_PR) && id.test(PREPARE_RUN_ID));
  let plan;
  if (MODE === 'recover') {
    assert(id.test(RECEIPT_RUN_ID));
    plan = (await loadReceipt(RECEIPT_RUN_ID)).plan;
    assert(plan.workflow === env.CALLEE && plan.prepareWorkflowSha === env.PIN);
  } else {
    assert(MODE === 'publish' && !RECEIPT_RUN_ID);
    plan = await approvedPlan();
  }
  paths(plan.lane, plan.version);
  if (MODE === 'publish') {
    assert(!await api('/git/ref/tags/' + plan.version, null, true), 'Release reserved. Use recover.');
  }
  output('version', plan.version);
  output('lane', plan.lane);
  output('source', plan.sourceSha);
}

async function prepare() {
  const plan = await openRelease({ ...await candidate(), paths: paths(LANE, VERSION),
    head: ['sdk-publisher', LANE, VERSION, GITHUB_RUN_ID, SOURCE_SHA].join('/'),
    title: 'chore(release): ' + LANE + ' ' + VERSION });
  writeFileSync('release-plan.json', JSON.stringify(plan), { flag: 'wx' });
  output('pr', plan.releasePr);
  appendFileSync(env.GITHUB_STEP_SUMMARY, 'https://github.com/amplitude/experiment-evaluation/pull/' + plan.releasePr + '\n');
}

async function saveReceipt() {
  const plan = await approvedPlan();
  assert(plan.version === VERSION && plan.lane === LANE);
  await verifyMerge(plan);
  const record = { plan, merge: REVISION };
  if (LANE !== 'evaluation-interop') {
    await requireArtifact(SIGNED_ID, 'signed');
    central(); // Verify the approved manifest and exact component list before reserving the tag.
    record.artifact = SIGNED_ID;
    record.digest = DIGEST;
    record.manifest = readFileSync('signed/SHA256SUMS', 'utf8');
    assert(/^[0-9a-f]{40}$/i.test(env.FINGERPRINT), 'Expected a 40-hex signing fingerprint');
    record.fingerprint = env.FINGERPRINT;
  }
  writeFileSync('release-receipt.json', JSON.stringify(record), { flag: 'wx' });
}

const tagRecord = (run, record) => ({ prepare: PREPARE_RUN_ID, run, receiptHash: digest(JSON.stringify(record)) });

// The public tag binds the private receipt to this exact reviewed revision.
async function loadReceipt(run) {
  const record = await receipt(run);
  const { version, lane } = record.plan;
  paths(lane, version);
  const ref = await api('/git/ref/tags/' + version);
  assert(ref.ref === 'refs/tags/' + version && ref.object.type === 'tag' && /^[a-f0-9]{40}$/.test(ref.object.sha));
  const tag = await api('/git/tags/' + ref.object.sha);
  assert(tag.tag === version && tag.object.type === 'commit' && tag.object.sha === REVISION);
  assert.deepEqual(JSON.parse(tag.message), tagRecord(run, record));
  return record;
}

async function reserve() {
  assert(MODE === 'publish' && !RECEIPT_RUN_ID && env.GITHUB_RUN_ATTEMPT === '1');
  await requireArtifact(env.RECEIPT_ID, 'release-receipt-' + env.SDK_ID);
  const saved = await receipt(GITHUB_RUN_ID);
  assert.deepEqual(saved, JSON.parse(readFileSync('release-receipt.json')));
  const object = await api('/git/tags', { tag: VERSION, message: JSON.stringify(tagRecord(GITHUB_RUN_ID, saved)),
    object: REVISION, type: 'commit' });
  assert(/^[a-f0-9]{40}$/.test(object.sha));
  await api('/git/refs', { ref: 'refs/tags/' + VERSION, sha: object.sha });
  await loadReceipt(GITHUB_RUN_ID);
}

async function manifest() {
  const record = await loadReceipt(RECEIPT_RUN_ID || GITHUB_RUN_ID);
  assert(record.plan.version === VERSION && record.plan.lane === LANE);
  if (LANE === 'evaluation-interop') {
    mkdirSync('verified');
    writeFileSync('verified/tag.json', JSON.stringify(record));
    return;
  }
  assert(id.test(record.artifact) && digest(record.manifest) === record.digest);
  mkdirSync('signed');
  writeFileSync('signed/SHA256SUMS', record.manifest);
  output('signed', record.artifact);
  output('digest', record.digest);
}

const command = process.argv[2];
if (command === 'upload' || command === 'verify') {
  assert(LANE !== 'evaluation-interop');
  await central()[command]();
} else {
  await ({ request, prepare, saveReceipt, reserve, manifest,
    ready: () => markPrepared(JSON.parse(readFileSync('release-plan.json')), env.PLAN_ID),
  })[command]();
}
