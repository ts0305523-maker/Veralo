const r = require('express').Router();
const { z } = require('zod');
const { requireAuth, requirePlan } = require('../middleware/auth');
const { runAI } = require('../services/ai');
const { pool } = require('../db');

const modules = {
  'opportunity-discovery': ['Opportunity Discovery', 'Identify customer pain, buyer, current alternatives, willingness-to-pay evidence, competition, distribution, regulatory exposure, test plan and explicit go/no-go. Separate evidence from assumptions.'],
  'competitor-intelligence': ['Competitor Intelligence', 'Build a competitor comparison from only information supplied. Compare positioning, target customer, pricing evidence, strengths, weaknesses, switching costs and unknowns. Never invent competitor facts.'],
  'company-architect': ['Company Architect', 'Design an operating model: customer, value proposition, workflows, roles, systems, unit economics, risks, milestones and measurable operating KPIs.'],
  'engineering-studio': ['Engineering Studio', 'Turn the request into an engineering plan: architecture, components, API contracts, data model, security boundaries, failure handling, tests and deployment sequence.'],
  'evidence-vault': ['Evidence Vault', 'Classify each claim as verified input, inference, assumption or unknown. Build an evidence ledger with source, date, strength, contradiction and next verification step.'],
  'execution-center': ['Execution Center', 'Convert the objective into prioritized work packages with owner role, dependencies, acceptance criteria, risk and realistic sequence.'],
  'financial-intelligence': ['Financial Intelligence', 'Build transparent revenue, cost, margin, cash runway and sensitivity scenarios. Show formulas and assumptions; do not fabricate market data.'],
  'launch-auditor': ['Launch Auditor', 'Audit launch readiness across product, security, legal, privacy, operations, support, analytics, payments and go-to-market. Mark blockers separately from improvements.'],
  'market-watchtower': ['Market Watchtower', 'Analyze the market using supplied evidence. Identify customer segments, regulatory triggers, demand signals, substitutes and unknowns. Do not invent current market facts.'],
  'red-team': ['Red Team', 'Challenge the plan. Identify abuse cases, failure modes, adversarial inputs, security/privacy risks, operational risks and mitigations. Keep testing defensive and authorized.'],
  'validation-lab': ['Validation Lab', 'Design falsifiable experiments with hypothesis, target sample, method, success threshold, cost, duration and decision rule. Prioritize cheap tests.'],
  'war-room': ['War Room', 'Analyze the situation under time pressure. State the decision, options, trade-offs, immediate actions, contingency triggers and unresolved information.']
};
r.get('/modules', requireAuth, (req, res) => {
  res.json({ modules: Object.entries(modules).map(([id, [name]]) => ({ id, name })) });
});
r.post('/:module/run', requireAuth, requirePlan(), async (req, res) => {
  const module = modules[req.params.module];
  if (!module) return res.status(404).json({ error: 'Unknown intelligence module' });
  const p = z.object({
    input: z.string().min(10).max(12000),
    provider: z.enum(['google','groq','openrouter','mistral','cloudflare','openai']).optional()
  }).safeParse(req.body || {});
  if (!p.success) return res.status(400).json({ error: 'Provide 10–12,000 characters of context.' });
  const [name, instructions] = module;
  try {
    const result = await runAI({
      user: req.user, provider: p.data.provider,
      messages: [
        { role: 'user', content: `You are ${name}, a rigorous business intelligence analyst. ${instructions}\n\nOutput structure: Executive finding; Analysis; Evidence vs assumptions; Risks; Recommended next actions. Be concise but specific. Context:\n${p.data.input}` }
      ],
      maxTokens: 2500, allowFallback: true
    });
    const saved = await pool.query(
      `INSERT INTO intelligence_runs(user_id,module_id,input_text,output_text,provider,model)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING id,created_at`,
      [req.user.id, req.params.module, p.data.input, result.output, result.provider || null, result.model || null]
    );
    res.json({ run_id:saved.rows[0].id, created_at:saved.rows[0].created_at, module: req.params.module, name, ...result, disclaimer: 'Decision support only. Verify legal, tax, financial and market claims independently.' });
  } catch (e) {
    console.error(`Intelligence module ${req.params.module} failed:`, e.status || 'unknown');
    res.status(502).json({ error: 'Analysis failed. Check AI provider configuration.' });
  }
});

r.get('/history',requireAuth,async(req,res)=>{
 const p=z.object({module:z.string().optional()}).safeParse(req.query);
 if(!p.success)return res.status(400).json({error:'Invalid filter'});
 const q=await pool.query(`SELECT id,module_id,LEFT(input_text,500) AS input_preview,LEFT(output_text,1200) AS output_preview,provider,model,created_at
 FROM intelligence_runs WHERE user_id=$1 AND ($2::text IS NULL OR module_id=$2) ORDER BY created_at DESC LIMIT 100`,
 [req.user.id,p.data.module||null]);
 res.json({runs:q.rows});
});
r.get('/history/:id',requireAuth,async(req,res)=>{
 const q=await pool.query('SELECT * FROM intelligence_runs WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]);
 if(!q.rows[0])return res.status(404).json({error:'Analysis not found'});res.json({run:q.rows[0]});
});
module.exports = r;
