import assert from 'node:assert/strict';
import test from 'node:test';

import { completionOutput, terminalConclusion } from './update-store-submission-checks.mjs';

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
