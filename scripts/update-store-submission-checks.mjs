#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const mobileDir = fileURLToPath(new URL('../mobile/', import.meta.url));
const npxPath = join(dirname(process.execPath), process.platform === 'win32' ? 'npx.cmd' : 'npx');
const finalSubmissionTitles = {
  success: 'EAS submission finished',
  failure: 'EAS submission failed',
  cancelled: 'EAS submission canceled',
};
const finalSubmissionTitleSet = new Set(Object.values(finalSubmissionTitles));

export function terminalConclusion(status) {
  const normalized = String(status ?? '').replaceAll('_', '-').toLowerCase();
  if (normalized === 'finished') return 'success';
  if (normalized === 'errored') return 'failure';
  if (normalized === 'canceled' || normalized === 'cancelled') return 'cancelled';
  return null;
}

export function completionOutput(conclusion, submission) {
  const errorCode = submission?.error?.errorCode;
  if (conclusion === 'success') {
    return {
      title: finalSubmissionTitles.success,
      summary: 'EAS Submit completed successfully.',
    };
  }
  if (conclusion === 'cancelled') {
    return {
      title: finalSubmissionTitles.cancelled,
      summary: 'EAS Submit was canceled. Open the submission for details.',
    };
  }
  return {
    title: finalSubmissionTitles.failure,
    summary: `EAS Submit reported an error${errorCode ? ` (${errorCode})` : ''}. Open the submission for details.`,
  };
}

export function hasFinalSubmissionResult(checkRun) {
  return finalSubmissionTitleSet.has(checkRun?.output?.title);
}

export function expoCliEnv(env = process.env) {
  const childEnv = { CI: 'true' };
  for (const key of [
    'EXPO_TOKEN',
    'HOME',
    'PATH',
    'TMPDIR',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'no_proxy',
  ]) {
    if (env[key] !== undefined) childEnv[key] = env[key];
  }
  return childEnv;
}

function viewSubmission(submissionId) {
  try {
    const stdout = execFileSync(
      npxPath,
      ['--yes', '--ignore-scripts', 'eas-cli@28.2.0', 'submit:view', submissionId, '--json'],
      {
        cwd: mobileDir,
        encoding: 'utf8',
        env: expoCliEnv(),
        maxBuffer: 10 * 1024 * 1024,
        timeout: 60_000,
      }
    );
    return JSON.parse(stdout);
  } catch {
    throw new Error('eas submit:view failed');
  }
}

async function githubRequest(path, options = {}) {
  const repository = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repository || !token) throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are required');

  const apiUrl = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  return fetch(`${apiUrl}/repos/${repository}${path}`, {
    ...options,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
      ...options.headers,
    },
  });
}

async function getCheckRun(pending) {
  const response = await githubRequest(`/check-runs/${pending.checkRunId}`);
  if (!response.ok) {
    throw new Error(`GitHub check lookup failed with HTTP ${response.status}`);
  }
  return response.json();
}

export function assertCheckBinding(checkRun, pending) {
  if (
    checkRun.external_id !== pending.submissionId ||
    checkRun.head_sha !== pending.headSha ||
    checkRun.app?.slug !== 'github-actions'
  ) {
    throw new Error('GitHub check does not match the verified submission');
  }
}

async function updateCheckRun(pending, conclusion, submission) {
  const response = await githubRequest(`/check-runs/${pending.checkRunId}`, {
    method: 'PATCH',
    body: JSON.stringify({
      status: 'completed',
      conclusion,
      completed_at: new Date().toISOString(),
      output: completionOutput(conclusion, submission),
    }),
  });

  if (!response.ok) {
    throw new Error(`GitHub check update failed with HTTP ${response.status}`);
  }
}

async function deleteArtifact(pending) {
  const response = await githubRequest(`/actions/artifacts/${pending.artifactId}`, { method: 'DELETE' });
  if (!response.ok && response.status !== 404) {
    throw new Error(`GitHub artifact cleanup failed with HTTP ${response.status}`);
  }
}

async function main() {
  const [pendingPath] = process.argv.slice(2);
  if (!pendingPath) throw new Error('Usage: update-store-submission-checks.mjs <pending-json>');
  const pending = JSON.parse(readFileSync(pendingPath, 'utf8'));
  if (!Array.isArray(pending)) throw new Error('Pending submission file must contain an array');

  let completed = 0;
  let waiting = 0;
  let failures = 0;

  for (const item of pending) {
    try {
      const checkRun = await getCheckRun(item);
      assertCheckBinding(checkRun, item);
      if (checkRun.status === 'completed' && hasFinalSubmissionResult(checkRun)) {
        if (item.artifactId) await deleteArtifact(item);
        completed += 1;
        console.log(`${item.name}: already completed`);
        continue;
      }

      const submission = viewSubmission(item.submissionId);
      const conclusion = terminalConclusion(submission.status);
      if (!conclusion) {
        waiting += 1;
        console.log(`${item.name}: still ${String(submission.status).toLowerCase().replaceAll('_', '-')}`);
        continue;
      }
      await updateCheckRun(item, conclusion, submission);
      if (item.artifactId) await deleteArtifact(item);
      completed += 1;
      console.log(`${item.name}: marked ${conclusion}`);
    } catch (error) {
      failures += 1;
      console.error(`${item.name}: ${error.message}`);
    }
  }

  console.log(`Submission checks: ${completed} completed, ${waiting} waiting, ${failures} failed`);
  if (failures) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
