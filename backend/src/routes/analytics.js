const r = require('express').Router();
const { z } = require('zod');
const { requireAuth, requireOwner } = require('../middleware/auth');
const { pool } = require('../db');
r.post('/event', async (req, res) => {
 const p=z.object({event:z.string().min(1).max(80),page:z.string().max(300).optional(),anonymousId:z.string().max(100).optional(),deviceClass:z.enum(['mobile','tablet','desktop']).optional(),countryCode:z.string().length(2).optional()}).safeParse(req.body||{});
 if(!p.success)return res.status(400).json({error:'Invalid analytics event'});
 let userId=null;const header=req.headers.authorization||'';
 if(header.startsWith('Bearer ')){try{const jwt=require('jsonwebtoken');const payload=jwt.verify(header.slice(7),process.env.JWT_SECRET,{issuer:'project-zero-x'});userId=payload.sub;}catch{}}
 await pool.query('INSERT INTO analytics_events(user_id,anonymous_id,event_name,page,device_class,country_code) VALUES($1,$2,$3,$4,$5,$6)',[userId,p.data.anonymousId||null,p.data.event,p.data.page||null,p.data.deviceClass||null,p.data.countryCode?.toUpperCase()||null]);
 res.json({ok:true});
});
r.get('/usage',requireAuth,async(req,res)=>{
 const q=await pool.query(`SELECT COUNT(*)::int AS requests,COUNT(*) FILTER(WHERE success)::int AS successful,
 COUNT(DISTINCT DATE(created_at))::int AS active_days,COALESCE(SUM(input_tokens+output_tokens),0)::bigint AS tokens
 FROM usage_events WHERE user_id=$1 AND created_at>NOW()-INTERVAL '30 days'`,[req.user.id]);res.json(q.rows[0]);
});
r.get('/overview',requireAuth,requireOwner,async(req,res)=>{
 const [daily,devices,countries,pages,conversion,visitors]=await Promise.all([
 pool.query(`SELECT DATE(created_at) day,COUNT(*)::int events,COUNT(DISTINCT COALESCE(user_id::text,anonymous_id))::int visitors FROM analytics_events WHERE created_at>NOW()-INTERVAL '30 days' GROUP BY 1 ORDER BY 1`),
 pool.query(`SELECT COALESCE(device_class,'unknown') device,COUNT(*)::int events FROM analytics_events WHERE created_at>NOW()-INTERVAL '30 days' GROUP BY 1`),
 pool.query(`SELECT COALESCE(country_code,'unknown') country,COUNT(DISTINCT COALESCE(user_id::text,anonymous_id))::int visitors FROM analytics_events WHERE created_at>NOW()-INTERVAL '30 days' GROUP BY 1 ORDER BY visitors DESC LIMIT 20`),
 pool.query(`SELECT COALESCE(page,'unknown') page,COUNT(*)::int views FROM analytics_events WHERE event_name IN ('page_view','pageview') AND created_at>NOW()-INTERVAL '30 days' GROUP BY 1 ORDER BY views DESC LIMIT 20`),
 pool.query(`SELECT (SELECT COUNT(*) FROM users)::int accounts,(SELECT COUNT(DISTINCT user_id) FROM analytics_events WHERE user_id IS NOT NULL AND created_at>NOW()-INTERVAL '30 days')::int active_users,(SELECT COUNT(*) FROM users WHERE subscription_status IN ('active','trialing'))::int paying_or_trialing`),
 pool.query(`SELECT COUNT(DISTINCT COALESCE(user_id::text,anonymous_id))::int total FROM analytics_events WHERE created_at>NOW()-INTERVAL '30 days'`)
 ]);
 res.json({daily:daily.rows,devices:devices.rows,countries:countries.rows,pages:pages.rows,conversion:conversion.rows[0],visitors:visitors.rows[0].total});
});
module.exports=r;