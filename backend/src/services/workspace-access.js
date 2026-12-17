'use strict';
const {pool}=require('../db');
async function getWorkspaceAccess(userId,workspaceId){const q=await pool.query(`SELECT w.id,w.owner_user_id,w.organisation_id,w.country_code,COALESCE(wm.role,'owner') role FROM workspaces w LEFT JOIN workspace_members wm ON wm.workspace_id=w.id AND wm.user_id=$1 WHERE w.id=$2 AND (w.owner_user_id=$1 OR wm.user_id=$1)`,[userId,workspaceId]);return q.rows[0]||null;}
async function canManageWorkspace(userId,workspaceId){const a=await getWorkspaceAccess(userId,workspaceId);return !!a&&['owner','admin','accountant'].includes(a.role);}
module.exports={getWorkspaceAccess,canManageWorkspace};
