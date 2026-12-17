'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const modulePath = path.resolve(__dirname, '../src/config/instance.js');

function loadConfig(env) {
  const script = `const c=require(${JSON.stringify(modulePath)});process.stdout.write(JSON.stringify(c));`;
  const result = spawnSync(process.execPath, ['-e', script], {
    env: { ...process.env, NODE_ENV: 'test', ...env },
    encoding: 'utf8'
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout);
}

test('primary defaults to migrations and scheduled jobs enabled', () => {
  const config = loadConfig({ INSTANCE_ROLE: 'primary', INSTANCE_ID: 'test-primary' });
  assert.equal(config.runMigrations, true);
  assert.equal(config.runScheduledJobs, true);
});

test('backup defaults never to migrations or scheduled jobs', () => {
  const config = loadConfig({ INSTANCE_ROLE: 'backup', INSTANCE_ID: 'test-backup' });
  assert.equal(config.runMigrations, false);
  assert.equal(config.runScheduledJobs, false);
  assert.equal(config.dbPoolMax, 5);
});

test('invalid role is rejected', () => {
  const result = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(modulePath)})`], {
    env: { ...process.env, NODE_ENV: 'test', INSTANCE_ROLE: 'standby' },
    encoding: 'utf8'
  });
  assert.notEqual(result.status, 0);
});
