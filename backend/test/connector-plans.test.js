'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const hasDatabase = Boolean(process.env.DATABASE_URL);
const { pool, migrate } = require('../src/db');
const {
  getAllowedProviders,
  requiredPlanFor,
  getPlanLimits,
  getPlanForUser,
  listPublicPlans
} = require('../src/services/plans');

test('connector entitlement matrix and plan-change pause/resume', { skip: !hasDatabase }, async (t) => {
  await migrate();

  const expected = {
    free: [],
    solo: [],
    professional: ['fakturownia', 'ifirma', 'infakt', 'wfirma'],
    accountant: ['fakturownia', 'ifirma', 'infakt', 'wfirma'],
    accountant_plus: ['fakturownia', 'generic_api', 'ifirma', 'infakt', 'quickbooks', 'wfirma', 'xero'],
    enterprise: ['fakturownia', 'generic_api', 'ifirma', 'infakt', 'quickbooks', 'wfirma', 'xero']
  };

  for (const [plan, providers] of Object.entries(expected)) {
    assert.deepEqual(await getAllowedProviders(plan), providers, `${plan} provider list`);
  }

  assert.equal(await requiredPlanFor('quickbooks'), 'accountant_plus');
  assert.equal(await requiredPlanFor('xero'), 'accountant_plus');
  for (const provider of ['fakturownia', 'wfirma', 'infakt', 'ifirma']) {
    assert.equal(await requiredPlanFor(provider), 'professional');
  }

  assert.equal((await getPlanLimits('professional')).connectors, 1);
  assert.equal((await getPlanLimits('accountant')).connectors, 15);
  assert.equal((await getPlanLimits('accountant_plus')).connectors, 50);

  const plans = await listPublicPlans();
  assert.ok(plans.every((plan) => plan.limits.connectors !== 99));
  assert.ok(plans.every((plan) => Array.isArray(plan.connector_providers)));

  const email = `round3-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`;
  let userId;
  let organisationId;
  try {
    const user = await pool.query(
      `INSERT INTO users(email,password_hash,plan)
       VALUES($1,'not-a-real-password-hash','accountant_plus') RETURNING id`,
      [email]
    );
    userId = user.rows[0].id;

    const organisation = await pool.query(
      `INSERT INTO organisations(name,owner_user_id,plan_id)
       VALUES('Round 3 connector test',$1,'accountant_plus') RETURNING id`,
      [userId]
    );
    organisationId = organisation.rows[0].id;
    await pool.query(
      `INSERT INTO organisation_members(organisation_id,user_id,role)
       VALUES($1,$2,'owner')`,
      [organisationId, userId]
    );
    await pool.query(
      `INSERT INTO oauth_connections(user_id,provider,status,access_token_enc,refresh_token_enc)
       VALUES($1,'quickbooks','authorized','encrypted-access','encrypted-refresh')`,
      [userId]
    );
    for (const provider of ['fakturownia','wfirma','infakt']) {
      await pool.query(
        `INSERT INTO oauth_connections(user_id,provider,status)
         VALUES($1,$2,'authorized')`,
        [userId, provider]
      );
    }

    assert.equal(await getPlanForUser(userId, 'free'), 'accountant_plus');

    await pool.query("UPDATE users SET plan='accountant' WHERE id=$1", [userId]);
    let connection = await pool.query(
      'SELECT provider,status,access_token_enc,refresh_token_enc FROM oauth_connections WHERE user_id=$1 ORDER BY provider',
      [userId]
    );
    const quickbooks = connection.rows.find((row) => row.provider === 'quickbooks');
    assert.equal(quickbooks.status, 'paused_not_in_plan');
    assert.equal(quickbooks.access_token_enc, 'encrypted-access');
    assert.equal(quickbooks.refresh_token_enc, 'encrypted-refresh');

    await pool.query("UPDATE users SET plan='professional' WHERE id=$1", [userId]);
    connection = await pool.query(
      'SELECT provider,status,meta FROM oauth_connections WHERE user_id=$1 ORDER BY created_at',
      [userId]
    );
    assert.equal(connection.rows.filter((row) => row.status === 'authorized').length, 1);
    assert.equal(connection.rows.filter((row) => row.status === 'paused_not_in_plan').length, 3);
    assert.equal(
      connection.rows.filter((row) => row.meta?.paused_reason === 'connection_limit').length,
      2
    );

    const pauseAudit = await pool.query(
      `SELECT COUNT(*)::int AS count FROM central_audit_log
       WHERE organisation_id=$1 AND action='connector_paused_plan_downgrade'`,
      [organisationId]
    );
    assert.equal(pauseAudit.rows[0].count, 1);

    await pool.query("UPDATE users SET plan='accountant' WHERE id=$1", [userId]);
    connection = await pool.query(
      'SELECT status FROM oauth_connections WHERE user_id=$1',
      [userId]
    );
    assert.equal(connection.rows.filter((row) => row.status === 'authorized').length, 3);
    assert.equal(connection.rows.filter((row) => row.status === 'paused_not_in_plan').length, 1);

    await pool.query("UPDATE users SET plan='accountant_plus' WHERE id=$1", [userId]);
    connection = await pool.query(
      'SELECT status FROM oauth_connections WHERE user_id=$1',
      [userId]
    );
    assert.equal(connection.rows.every((row) => row.status === 'authorized'), true);
  } finally {
    if (userId) await pool.query('DELETE FROM users WHERE id=$1', [userId]);
  }
});

test.after(async () => {
  if (hasDatabase) await pool.end();
});
