 'use strict';
const {pool}=require('../db');
async function writeAudit({organisationId=null,workspaceId=null,actorUserId=null,action,entityType,entityId=null,evidence={},req=null}){
 if(!action||!entityType) throw new Error('Audit action and entity type are required');
 await pool.query(`INSERT INTO central_audit_log(organisation_id,workspace_id,actor_user_id,action,entity_type,entity_id,ip_address,user_agent,evidence)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[organisationId,workspaceId,actorUserId,action,entityType,String(entityId||'')||null,req?.ip||null,req?.get?.('user-agent')||null,JSON.stringify(evidence||{})]);
}
module.exports={writeAudit};
