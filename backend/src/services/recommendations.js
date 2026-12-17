/**
 * Advisory workflow recommendations for accountants.
 * Generated from open exceptions, pending documents and workspace activity.
 * Recommendations are suggestions only — never automatic actions.
 */
async function generateRecommendations(userId, workspaceId = null) {
  const { pool } = require('../db');
  const recommendations = [];

  const params = [userId];
  let wsFilter = '';
  if (workspaceId) {
    params.push(workspaceId);
    wsFilter = ` AND workspace_id = $${params.length}`;
  }

  const openExceptions = await pool.query(
    `SELECT severity, COUNT(*)::int AS cnt
     FROM exception_alerts
     WHERE user_id = $1 AND resolved_at IS NULL ${wsFilter}
     GROUP BY severity`,
    params
  );
  const critical = openExceptions.rows.find(r => r.severity === 'critical')?.cnt || 0;
  const warning = openExceptions.rows.find(r => r.severity === 'warning')?.cnt || 0;
  if (critical > 0) {
    recommendations.push({
      recommendation_type: 'resolve_exceptions',
      priority: 10,
      title: `Resolve ${critical} critical exception${critical === 1 ? '' : 's'}`,
      description: 'Critical issues (missing invoice numbers, total mismatches, possible duplicates) should be reviewed before export or authority submission.',
      evidence: { critical, warning }
    });
  } else if (warning > 0) {
    recommendations.push({
      recommendation_type: 'review_warnings',
      priority: 40,
      title: `Review ${warning} warning-level exception${warning === 1 ? '' : 's'}`,
      description: 'Warnings include missing dates, foreign-supplier hints and unusual amounts. Confirm before finalising records.',
      evidence: { warning }
    });
  }

  const pending = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM documents
     WHERE user_id = $1 AND status IN ('uploaded','extracted','needs_review') ${wsFilter}`,
    params
  );
  const pendingCount = pending.rows[0]?.cnt || 0;
  if (pendingCount > 0) {
    recommendations.push({
      recommendation_type: 'process_pending',
      priority: 20,
      title: `Process ${pendingCount} pending document${pendingCount === 1 ? '' : 's'}`,
      description: 'Documents awaiting human review or field confirmation. Confirm OCR suggestions against the source invoice.',
      evidence: { pending: pendingCount }
    });
  }

  const stale = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM documents
     WHERE user_id = $1 AND status = 'needs_review'
       AND created_at < NOW() - INTERVAL '7 days' ${wsFilter}`,
    params
  );
  if ((stale.rows[0]?.cnt || 0) > 0) {
    recommendations.push({
      recommendation_type: 'stale_reviews',
      priority: 25,
      title: `${stale.rows[0].cnt} document(s) waiting more than 7 days`,
      description: 'Long-pending reviews increase the risk of missed filing deadlines. Prioritise older needs_review items.',
      evidence: { stale: stale.rows[0].cnt }
    });
  }

  const workspaces = await pool.query(
    `SELECT w.id, w.name,
            (SELECT COUNT(*)::int FROM documents d WHERE d.workspace_id = w.id AND d.status IN ('uploaded','extracted','needs_review')) AS pending
     FROM workspaces w
     WHERE w.owner_user_id = $1
     ORDER BY pending DESC
     LIMIT 5`,
    [userId]
  );
  for (const ws of workspaces.rows) {
    if (ws.pending > 0) {
      recommendations.push({
        recommendation_type: 'workspace_focus',
        priority: 35,
        title: `Focus on workspace “${ws.name}” (${ws.pending} pending)`,
        description: 'This client workspace has the highest number of unfinished documents among your clients.',
        evidence: { workspace_id: ws.id, pending: ws.pending }
      });
    }
  }

  const noRecentRecon = await pool.query(
    `SELECT MAX(created_at) AS last_run FROM reconciliation_runs WHERE user_id = $1 ${wsFilter}`,
    params
  );
  const lastRun = noRecentRecon.rows[0]?.last_run;
  if (!lastRun || (Date.now() - new Date(lastRun).getTime()) > 7 * 86400000) {
    recommendations.push({
      recommendation_type: 'run_reconciliation',
      priority: 45,
      title: 'Run reconciliation',
      description: lastRun
        ? 'Last reconciliation was more than 7 days ago. Re-scan for duplicates, arithmetic mismatches and foreign-supplier flags.'
        : 'No reconciliation run found. Scan documents for missing fields, duplicates and totals mismatches.',
      evidence: { last_run: lastRun || null }
    });
  }

  // Persist (replace prior non-dismissed auto recommendations of same types for this user/workspace)
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE workflow_recommendations SET dismissed_at = NOW()
       WHERE user_id = $1 AND dismissed_at IS NULL
         AND recommendation_type = ANY($2)
         AND ($3::uuid IS NULL OR workspace_id = $3)`,
      [userId, recommendations.map(r => r.recommendation_type), workspaceId]
    );
    for (const rec of recommendations) {
      await client.query(
        `INSERT INTO workflow_recommendations(user_id, workspace_id, recommendation_type, priority, title, description, evidence)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [userId, workspaceId, rec.recommendation_type, rec.priority, rec.title, rec.description, JSON.stringify(rec.evidence)]
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }

  return recommendations.sort((a, b) => a.priority - b.priority);
}

async function listRecommendations(userId, workspaceId = null) {
  const { pool } = require('../db');
  const params = [userId];
  let sql = `SELECT * FROM workflow_recommendations
             WHERE user_id = $1 AND dismissed_at IS NULL`;
  if (workspaceId) {
    params.push(workspaceId);
    sql += ` AND (workspace_id = $${params.length} OR workspace_id IS NULL)`;
  }
  sql += ' ORDER BY priority ASC, created_at DESC LIMIT 50';
  const q = await pool.query(sql, params);
  return q.rows;
}

async function dismissRecommendation(userId, id) {
  const { pool } = require('../db');
  const q = await pool.query(
    `UPDATE workflow_recommendations SET dismissed_at = NOW()
     WHERE id = $1 AND user_id = $2 AND dismissed_at IS NULL RETURNING id`,
    [id, userId]
  );
  return q.rows[0] || null;
}

module.exports = { generateRecommendations, listRecommendations, dismissRecommendation };
