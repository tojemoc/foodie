#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const VERSION_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseVersion(input) {
  const match = VERSION_RE.exec(input.trim());
  if (!match) throw new Error(`Invalid MAJOR.MINOR.PATCH version: ${input}`);
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function formatVersion({ major, minor, patch }) {
  return `${major}.${minor}.${patch}`;
}

function compareVersions(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

export function latestProductionVersion(tags, fallbackVersion) {
  const productionVersions = [];
  const legacyDevelopmentVersions = [];

  for (const tag of tags) {
    if (VERSION_RE.test(tag)) {
      productionVersions.push(parseVersion(tag));
      continue;
    }

    const legacy = /^development-v(\d+\.\d+\.\d+)-build\d+$/.exec(tag);
    if (legacy) legacyDevelopmentVersions.push(parseVersion(legacy[1]));
  }

  if (productionVersions.length) {
    return formatVersion([...productionVersions, ...legacyDevelopmentVersions].sort(compareVersions).at(-1));
  }
  return formatVersion([parseVersion(fallbackVersion), ...legacyDevelopmentVersions].sort(compareVersions).at(-1));
}

export function nextProductionVersion(tags, fallbackVersion, bump) {
  if (!['patch', 'minor', 'major'].includes(bump)) {
    throw new Error(`Invalid bump "${bump}"; expected patch, minor, or major`);
  }

  const current = parseVersion(latestProductionVersion(tags, fallbackVersion));
  if (bump === 'major') return formatVersion({ major: current.major + 1, minor: 0, patch: 0 });
  if (bump === 'minor') return formatVersion({ major: current.major, minor: current.minor + 1, patch: 0 });
  return formatVersion({ major: current.major, minor: current.minor, patch: current.patch + 1 });
}

export function nextStagingVersion(tags, fallbackVersion) {
  const baseVersion = nextProductionVersion(tags, fallbackVersion, 'patch');
  const escapedBase = baseVersion.replaceAll('.', '\\.');
  const stagingRe = new RegExp(`^v${escapedBase}-staging([1-9]\\d*)$`);
  const buildNumber = tags.reduce((highest, tag) => {
    const match = stagingRe.exec(tag);
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0) + 1;

  return {
    baseVersion,
    buildNumber,
    version: `${baseVersion}-staging${buildNumber}`,
  };
}

function gitTags() {
  try {
    return execFileSync('git', ['tag', '--list'], { encoding: 'utf8' })
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    throw new Error('Could not list git tags; fetch the repository tags before calculating a release version');
  }
}

function appVersion() {
  const appJson = JSON.parse(readFileSync(new URL('../mobile/app.json', import.meta.url), 'utf8'));
  return appJson.expo.version;
}

function printOutput(values) {
  for (const [key, value] of Object.entries(values)) console.log(`${key}=${value}`);
}

function usage() {
  throw new Error('Usage: release-version.mjs production <patch|minor|major> | release-version.mjs staging');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, bump] = process.argv.slice(2);
  const tags = gitTags();
  const fallback = appVersion();

  if (command === 'production' && bump) {
    const version = nextProductionVersion(tags, fallback, bump);
    printOutput({ version, tag: `v${version}`, base_version: version });
  } else if (command === 'staging' && !bump) {
    const result = nextStagingVersion(tags, fallback);
    printOutput({
      version: result.version,
      tag: `v${result.version}`,
      base_version: result.baseVersion,
      build_number: result.buildNumber,
    });
  } else {
    usage();
  }
}
