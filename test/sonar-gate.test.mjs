import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {matchesGlob} from 'node:path';
import {collectGate, parseReceipt, renderGate, collectReliabilityIssues, renderReliabilityIssues} from '../scripts/sonar-gate.mjs';

const project = 'Zhou-chu_agent-workspace';
const receipt = `projectKey=${project}\nceTaskId=task-1\nceTaskUrl=https://untrusted.invalid/test\n`;

test('uses only the exact scanner task and analysis ID on the fixed Sonar HTTPS origin', async () => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push([String(url), options]);
    return new Response(JSON.stringify(calls.length === 1
      ? {task: {id: 'task-1', componentKey: project, status: 'SUCCESS', analysisId: 'analysis-1'}}
      : {projectStatus: {status: 'ERROR', conditions: [
        {status: 'ERROR', metricKey: 'new_coverage', actualValue: '32.5', errorThreshold: '80'},
      ]}}));
  };
  const gate = await collectGate(receipt, 'synthetic-token', fakeFetch);
  assert.deepEqual(calls.map(([url]) => url), [
    'https://sonarcloud.io/api/ce/task?id=task-1',
    'https://sonarcloud.io/api/qualitygates/project_status?analysisId=analysis-1',
  ]);
  for (const [, options] of calls) {
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-token');
  }
  assert.match(renderGate(gate), /\*\*ERROR\*\*/);
  assert.match(renderGate(gate), /32\.5.*80/);
});

test('wrong task or project cannot generate a pinned result', async () => {
  assert.throws(() => parseReceipt(receipt.replace(project, 'wrong')), /receipt-scope/);
  let calls = 0;
  await assert.rejects(collectGate(receipt, 'synthetic', async () => {
    calls++;
    return new Response(JSON.stringify({
      task: {id: 'task-1', componentKey: 'wrong', status: 'SUCCESS', analysisId: 'good'},
    }));
  }), /task-scope/);
  assert.equal(calls, 1);
});

test('only finite numeric values and static known metric names reach the summary', () => {
  const summary = renderGate({status: 'ERROR', conditions: [
    {status: 'ERROR', metricKey: 'new_security_rating', actualValue: '5', errorThreshold: '1'},
    {status: 'ERROR', metricKey: 'new_coverage', actualValue: 'evil-value', errorThreshold: '80'},
    {status: 'ERROR', metricKey: 'evil-title', actualValue: '2', errorThreshold: '1'},
  ], privateDetails: 'evil-private'});
  assert.match(summary, /new_security_rating.*5.*1/);
  assert.doesNotMatch(summary, /evil|new_coverage/);
  assert.match(summary, /2 omitted/);
});


test('reports bounded current PR reliability findings separately from exact quality gate', async () => {
  const calls = [];
  const rows = await collectReliabilityIssues('6', 'synthetic', async (url, options) => {
    calls.push(String(url));
    assert.equal(options.redirect, 'error');
    return new Response(JSON.stringify({issues: [
      {type:'BUG', component:project+':server/workspace.mjs', line:25, rule:'javascript:S1234', message:'private'},
      {type:'CODE_SMELL', component:project+':server/workspace.mjs', line:5, rule:'javascript:S9999'},
      {type:'BUG', component:'other:server/foo.mjs', line:1, rule:'javascript:S1234'},
    ]}));
  });
  assert.deepEqual(calls,['https://sonarcloud.io/api/issues/search?componentKeys=Zhou-chu_agent-workspace&pullRequest=6&types=BUG&resolved=false&ps=50']);
  assert.deepEqual(rows,[{path:'server/workspace.mjs',line:25,rule:'javascript:S1234'}]);
  assert.match(renderReliabilityIssues(rows), /not an analysis-specific receipt/);
  assert.doesNotMatch(renderReliabilityIssues(rows), /private|S9999/);
});

test('empty or unavailable reliability data cannot imply a passing quality gate', async () => {
  assert.match(renderReliabilityIssues([]), /does not mean the gate passed/);
  await assert.rejects(collectReliabilityIssues('6','synthetic',async()=>new Response('{}',{status:403})), /sonar-http-403/);
  await assert.rejects(collectReliabilityIssues('6','synthetic',async()=>new Response('{}')), /invalid-issues-response/);
});


test('Sonar coverage omits test harnesses without dropping production code from the gate', () => {
  const config = Object.fromEntries(readFileSync(new URL('../sonar-project.properties', import.meta.url), 'utf8')
    .split(/\r?\n/).filter(line => /^sonar\.[^=]+=/.test(line))
    .map(line => line.split('=')));
  const exclusions = config['sonar.coverage.exclusions']?.split(',') ?? [];
  const excluded = path => exclusions.some(pattern => matchesGlob(path, pattern));
  for (const path of [
    'test/core-workspace.test.mjs', 'frontend/test/support/protocol-mock.mjs',
    'storage/test/local.test.mjs', 'server/test/backend.test.mjs',
    'protocol/test/contracts.test.mjs', 'protocol/integration/workspace-contract.test.mjs',
    'e2e/human-im.spec.mjs',
  ]) assert.equal(excluded(path), true, path);
  for (const path of [
    'server/workspace.mjs', 'frontend/public/app.mjs', 'frontend/gateway/index.mjs',
    'storage/index.mjs', 'protocol/index.mjs', 'connector/mcp-chat.mjs',
    'scripts/sonar-gate.mjs', 'deploy/windows-bootstrap.ps1', 'frontend/build.mjs',
  ]) assert.equal(excluded(path), false, path);
  assert.equal(config['sonar.exclusions'], undefined);
  assert.equal(config['sonar.sources'], undefined);
  assert.equal(config['sonar.tests'], undefined);
});
