'use strict';
const crypto = require('node:crypto');
const { pool } = require('../db');
async function enqueue(jobType,payload={},options={}) {
  const key=options.idempotencyKey || null;
  const q=await pool.query(`INSERT INTO processing_jobs(job_type,workspace_id,document_id,payload,priority,max_attempts,idempotency_key)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(idempotency_key) WHERE idempotency_key IS NOT NULL DO UPDATE SET updated_at=processing_jobs.updated_at RETURNING *`,
    [jobType,options.workspaceId||null,options.documentId||null,JSON.stringify(payload),options.priority||100,options.maxAttempts||5,key]);
  return q.rows[0];
}
async function claim(workerId=crypto.randomUUID()) {
  const q=await pool.query(`WITH candidate AS (SELECT id FROM processing_jobs WHERE
    ((status='queued' AND run_after<=NOW()) OR (status='running' AND heartbeat_at < NOW()-INTERVAL '10 minutes'))
    AND attempts < max_attempts ORDER BY priority ASC,created_at ASC FOR UPDATE SKIP LOCKED LIMIT 1)
    UPDATE processing_jobs j SET status='running',locked_at=NOW(),heartbeat_at=NOW(),locked_by=$1,
    attempts=j.attempts+1,updated_at=NOW() FROM candidate c WHERE j.id=c.id RETURNING j.*`,[workerId]);
  return q.rows[0]||null;
}
async function progress(id,percent,step) { await pool.query(`UPDATE processing_jobs SET progress=$2,step_name=$3,heartbeat_at=NOW(),updated_at=NOW() WHERE id=$1 AND status='running'`,[id,Math.max(0,Math.min(100,Math.round(percent))),String(step||'working').slice(0,100)]); }
async function complete(id,result={}) { await pool.query(`UPDATE processing_jobs SET status='succeeded',progress=100,result=$2,locked_at=NULL,locked_by=NULL,heartbeat_at=NOW(),updated_at=NOW() WHERE id=$1`,[id,JSON.stringify(result)]); }
async function fail(job,error) { const dead=job.attempts>=job.max_attempts; const delay=Math.min(3600,Math.pow(2,job.attempts)*15)+Math.floor(Math.random()*10); await pool.query(`UPDATE processing_jobs SET status=$2,error_message=$3,dead_at=CASE WHEN $2='dead' THEN NOW() ELSE NULL END,run_after=NOW()+($4||' seconds')::interval,locked_at=NULL,locked_by=NULL,updated_at=NOW() WHERE id=$1`,[job.id,dead?'dead':'queued',String(error?.message||error).slice(0,2000),String(delay)]); }
async function runWorker(
  handlers,
  {
    pollMs = 1500,
    signal,
    concurrency = Number(process.env.WORKER_CONCURRENCY || 2)
  } = {}
) {
  const workerCount = Math.max(1, Math.min(8, Number(concurrency) || 2));
  const instanceId = process.env.INSTANCE_ID || process.env.RENDER_INSTANCE_ID || 'local';
  const workerPrefix = `worker-${instanceId}-${process.pid}`;

  async function workerLoop(index) {
    const workerId = `${workerPrefix}-${index}`;
    while (!signal?.aborted) {
      let job;
      try {
        job = await claim(workerId);
      } catch (error) {
        console.error(JSON.stringify({
          message: 'Queue claim failed',
          instance_id: instanceId,
          worker_id: workerId,
          error: error.message
        }));
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        continue;
      }

      if (!job) {
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        continue;
      }

      try {
        const handler = handlers[job.job_type];
        if (!handler) throw new Error(`No handler registered for ${job.job_type}`);
        const result = await handler(job, (update) => progress(job.id, update.percent, update.step));
        await complete(job.id, result || {});
      } catch (error) {
        await fail(job, error);
      }
    }
  }

  await Promise.all(
    Array.from({ length: workerCount }, (_, index) => workerLoop(index + 1))
  );
}

module.exports={enqueue,claim,progress,complete,fail,runWorker};
