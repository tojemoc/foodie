import assert from 'node:assert/strict';
import test from 'node:test';

import { assertCheckBinding, completionOutput, expoCliEnv, hasFinalSubmissionResult, terminalConclusion } from './update-store-submission-checks.mjs';

test('maps terminal EAS submission states to GitHub check conclusions', () => {
  assert.equal(terminalConclusion('FINISHED'), 'success');
  assert.equal(terminalConclusion('ERRORED'), 'failure');
  assert.equal(terminalConclusion('CANCELED'), 'cancelled');
  assert.equal(terminalConclusion('in-progress'), null);
  assert.equal(terminalConclusion('IN_QUEUE'), null);
});

test('failure output keeps the error code but not the free-text error', () => {
  const output = completionOutput('failure', {
    error: { errorCode: 'SUBMISSION_FAILED', message: 'private diagnostic text' },
  });
  assert.match(output.summary, /SUBMISSION_FAILED/);
  assert.doesNotMatch(output.summary, /private diagnostic text/);
});

test('check binding requires the same submission, commit, and GitHub Actions app', () => {
  const pending = { submissionId: 'submission-1', headSha: 'sha-1' };
  assert.doesNotThrow(() => assertCheckBinding({
    external_id: 'submission-1',
    head_sha: 'sha-1',
    app: { slug: 'github-actions' },
  }, pending));
  assert.throws(() => assertCheckBinding({
    external_id: 'submission-2',
    head_sha: 'sha-1',
    app: { slug: 'github-actions' },
  }, pending), /does not match/);
});

test('only known EAS result output counts as a final submission result', () => {
  assert.equal(hasFinalSubmissionResult({ output: { title: completionOutput('success').title } }), true);
  assert.equal(hasFinalSubmissionResult({ output: { title: completionOutput('failure').title } }), true);
  assert.equal(hasFinalSubmissionResult({ output: { title: completionOutput('cancelled').title } }), true);
  assert.equal(hasFinalSubmissionResult({ output: { title: 'Submission accepted by EAS' } }), false);
  assert.equal(hasFinalSubmissionResult({ output: null }), false);
});

test('Expo CLI environment excludes GitHub and runner credentials', () => {
  const env = expoCliEnv({
    EXPO_TOKEN: 'expo-token',
    GITHUB_TOKEN: 'github-token',
    ACTIONS_RUNTIME_TOKEN: 'runtime-token',
    HOME: '/home/test',
    PATH: '/fixed/bin',
  });
  assert.equal(env.EXPO_TOKEN, 'expo-token');
  assert.equal(env.HOME, '/home/test');
  assert.equal(env.PATH, '/fixed/bin');
  assert.equal('GITHUB_TOKEN' in env, false);
  assert.equal('ACTIONS_RUNTIME_TOKEN' in env, false);
});
