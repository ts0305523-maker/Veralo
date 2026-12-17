'use strict';
const {pool}=require('../db');
async function runGates(versionId,countryCode,rules){const v=await pool.query('SELECT * FROM country_pack_versions WHERE id=$1',[versionId]);if(!v.rows[0])throw new Error('Pack version not found');const [sources,prov,tests,prev]=await Promise.all([
 pool.query(`SELECT * FROM pack_sources WHERE country_code=$1 AND status='active'`,[countryCode]),
 pool.query('SELECT rule_id,COUNT(DISTINCT source_id)::int AS sources FROM pack_rule_provenance WHERE version_id=$1 GROUP BY rule_id',[versionId]),
 pool.query('SELECT * FROM pack_tests WHERE version_id=$1',[versionId]),
 pool.query('SELECT * FROM country_pack_versions WHERE country_code=$1 AND active=TRUE ORDER BY created_at DESC LIMIT 1',[countryCode])]);
 const now=Date.now(),maxAge=Number(process.env.PACK_SOURCE_MAX_AGE_DAYS||90)*86400000;const provMap=new Map(prov.rows.map(x=>[x.rule_id,x.sources]));const critical=new Set(['standard_vat_rate','currency','tax_id_format','mandatory_fields','e_invoice_mandate','effective_dates']);
 const conflict=rules.some(x=>x.disputed===true);const testResults=tests.map(t=>({name:t.name,pass:t.last_result?.pass===true,origin:t.origin}));
 const gates=[
 ['G1_SCHEMA_VALID',!!v.rows[0].rules&&typeof v.rows[0].rules==='object'],
 ['G2_RULES_CITED',rules.every(x=>x.source_id&&x.locator&&x.quote_or_locator&&sources.rows.some(s=>s.id===x.source_id))],
 ['G3_CRITICAL_CORROBORATED',rules.some(x=>critical.has(x.id)||critical.has(x.type))&&rules.filter(x=>critical.has(x.id)||critical.has(x.type)).every(x=>(provMap.get(x.id)||0)>=2&&x.verification_status!=='unverified')],
 ['G4_NO_UNRESOLVED_CONFLICTS',!conflict&&!(v.rows[0].rules?.conflicts||[]).length],
 ['G5_SOURCES_FRESH',sources.rows.length>0&&sources.rows.every(s=>now-new Date(s.retrieved_at).getTime()<=maxAge)],
 ['G6_GENERATED_TESTS_PASS',tests.rowCount>0&&testResults.every(x=>x.pass)],
 ['G7_ZERO_FALSE_VALID',Number(v.rows[0].test_summary?.false_valid_rate)===0 && tests.rows.some(x=>x.origin==='generated_defect')],
 ['G8_REGRESSION',!!v.rows[0].test_summary?.regression_passed],
 ['G9_MANDATE_FLAG_SOURCED',Boolean(v.rows[0].rules?.mandate_flag?.source_id&&v.rows[0].rules?.mandate_flag?.locator&&sources.rows.some(s=>s.id===v.rows[0].rules.mandate_flag.source_id))]
 ];
 for(const [gate,passed] of gates)await pool.query('INSERT INTO pack_gate_runs(version_id,gate_name,passed,details) VALUES($1,$2,$3,$4)',[versionId,gate,passed,JSON.stringify({checked_at:new Date().toISOString()})]);
 return {passed:gates.every(x=>x[1]),gates:gates.map(([name,passed])=>({name,passed})),failed:gates.filter(x=>!x[1]).map(x=>x[0])};}
module.exports={runGates};
