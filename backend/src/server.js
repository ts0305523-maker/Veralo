require('dotenv').config();
require('express-async-errors');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const { pool, migrate } = require('./db');

const auth = require('./routes/auth');
const ai = require('./routes/ai');
const assistant = require('./routes/assistant');
const intelligence = require('./routes/intelligence');
const admin = require('./routes/admin');
const billing = require('./routes/billing');
const analytics = require('./routes/analytics');
const documents = require('./routes/documents');
const workspaces = require('./routes/workspaces');
const organisations = require('./routes/organisations');
const fixAll = require('./routes/fix-all');
const collaboration = require('./routes/collaboration');
const customers = require('./routes/customers');
const packs = require('./routes/packs');
const integrations = require('./routes/integrations');
const privacy = require('./routes/privacy');
const reconciliation = require('./routes/reconciliation');
const invoices = require('./routes/invoices');
const plansRoute = require('./routes/plans');
const delivery = require('./routes/delivery');
const connectors = require('./routes/connectors');
const activity = require('./routes/activity');
const taxid = require('./routes/taxid');
const suppliers = require('./routes/suppliers');
const onboarding = require('./routes/onboarding');
const p3 = require('./routes/p3');
const sessionAuth = require('./routes/session-auth');
const { csrfProtection } = require('./middleware/csrf');
const instance = require('./config/instance');
const { edgeLock } = require('./middleware/edge-lock');
const { idempotency } = require('./middleware/idempotency');
const { PostgresRateLimitStore } = require('./services/rate-limit-store');

function validateEnvironment() {
  const errors = [];
  if (!process.env.DATABASE_URL) errors.push('DATABASE_URL is required');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) errors.push('JWT_SECRET must be at least 32 characters');
  if (!/^[a-fA-F0-9]{64}$/.test(process.env.ENCRYPTION_KEY || '')) errors.push('ENCRYPTION_KEY must be 64 hexadecimal characters');
  if (!process.env.FRONTEND_ORIGIN) errors.push('FRONTEND_ORIGIN is required');
  if (errors.length && process.env.NODE_ENV === 'production') throw new Error(`Invalid production configuration: ${errors.join('; ')}`);
  if (errors.length) console.warn('Configuration warnings:', errors.join('; '));
}
validateEnvironment();
if (instance.edgeLock && (!process.env.EDGE_SHARED_SECRET || process.env.EDGE_SHARED_SECRET.length < 32)) {
  throw new Error('EDGE_LOCK requires EDGE_SHARED_SECRET of at least 32 characters');
}

if(process.env.NODE_ENV==='production'&&process.env.DATABASE_SSL_REJECT_UNAUTHORIZED==='false')throw new Error('Production startup refused: database TLS certificate verification cannot be disabled.');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', false);
app.use((req, res, next) => {
  res.setHeader('X-Instance-Id', instance.id);
  next();
});
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
      workerSrc: ["'self'", 'blob:'],
      connectSrc: ["'self'", ...(process.env.CORS_ORIGINS || process.env.FRONTEND_ORIGIN || '').split(',').map(x => x.trim()).filter(Boolean), ...(process.env.API_PUBLIC_ORIGIN ? [process.env.API_PUBLIC_ORIGIN] : []), ...(process.env.STRIPE_JS_ORIGIN ? [process.env.STRIPE_JS_ORIGIN] : [])],
      imgSrc: ["'self'", 'data:', 'blob:'],
      styleSrc: ["'self'"],
      fontSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"]
    }
  },
  crossOriginEmbedderPolicy: false
}));
const allowedOrigins = (process.env.CORS_ORIGINS || process.env.FRONTEND_ORIGIN || '').split(',').map(x => x.trim()).filter(Boolean);
app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
    return cb(new Error('Origin not allowed'));
  },
  methods: ['GET','POST','PATCH','DELETE','OPTIONS'],
  allowedHeaders: ['Content-Type','Authorization','X-CSRF-Token','Idempotency-Key'],
  exposedHeaders: ['X-Instance-Id','X-Served-By'],
  maxAge: 600,
  credentials: true
}));

app.use(edgeLock);
app.get('/health', (req,res)=>res.status(200).json({status:'ok',instance_id:instance.id}));
app.get('/ready', async (req,res)=>{
  try {
    const status = await require('./services/ready').getReadyStatus();
    res.status(status.status === 'down' ? 503 : 200).json(status);
  } catch {
    res.status(503).json({status:'down',instance_id:instance.id,role:instance.role,version:instance.version});
  }
});
app.get('/api/status',async(req,res)=>{const status=await require('./services/status').getStatus();res.status(status.status==='ready'?200:503).json(status);});

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    const m = await pool.query('SELECT version FROM schema_migrations ORDER BY applied_at DESC LIMIT 1');
    res.json({ status: 'ok', database: 'connected', version: '4.0.0', latest_migration: m.rows[0]?.version || null });
  } catch {
    res.status(503).json({ status: 'degraded', database: 'unavailable' });
  }
});

// Stripe signature verification requires the raw request body.
app.post('/api/billing/webhook', rateLimit({ windowMs: 60 * 1000, limit: 120 }), express.raw({ type: 'application/json', limit: '1mb' }), billing.webhook);

app.use(cookieParser());
app.use('/api/p3/email-in/webhook',express.json({limit:'60mb',strict:true,verify:(req,res,buf)=>{req.rawBody=Buffer.from(buf);}}));
app.use(express.json({ limit: '1mb', strict: true, verify:(req,res,buf)=>{req.rawBody=Buffer.from(buf);} }));
app.use('/api', idempotency);
app.use('/api', csrfProtection);
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
app.use('/api/auth', rateLimit({
  windowMs: 15 * 60 * 1000, limit: 20,
  standardHeaders: 'draft-7', legacyHeaders: false,
  store: new PostgresRateLimitStore({ windowMs: 15 * 60 * 1000, prefix: 'auth' })
}), auth);
app.use('/api/ai', rateLimit({ windowMs: 60 * 1000, limit: 12 }), ai);
app.use('/api/assistant', assistant);
app.use('/api/intelligence', rateLimit({ windowMs: 60 * 1000, limit: 10 }), intelligence);
app.use('/api/documents', rateLimit({ windowMs: 60 * 1000, limit: 60 }), documents);
app.use('/api/workspaces', workspaces);
app.use('/api/organisations', organisations);
app.use('/api/fix-all', fixAll);
app.use('/api/collaboration', collaboration);
app.use('/api/customers', customers);
app.use('/api/packs', packs);
app.use('/api/analytics', analytics);
app.use('/api/admin/bootstrap', rateLimit({ windowMs: 60 * 60 * 1000, limit: 5 }), (req,res,next) => next());
app.use('/api/admin', admin);
app.use('/api/reviewer', require('./routes/reviewer'));
app.use('/api/billing', billing.router);
app.use('/api/integrations', integrations);
app.use('/api/privacy', privacy);
app.use('/api/reconciliation', reconciliation);
app.use('/api/invoices', rateLimit({ windowMs: 60 * 1000, limit: 60 }), invoices);
app.use('/api/plans', plansRoute);
app.use('/api/delivery', rateLimit({ windowMs: 60 * 1000, limit: 60 }), delivery);
app.use('/api/connectors', rateLimit({ windowMs: 60 * 1000, limit: 30 }), connectors);
app.use('/api/activity', activity);
app.use('/api/taxid', rateLimit({ windowMs: 60 * 1000, limit: 30 }), taxid);
app.use('/api/suppliers', suppliers);
app.use('/api/onboarding', onboarding);
app.use('/api/p3', rateLimit({ windowMs: 60 * 1000, limit: 60 }), p3);
app.use('/api/session', sessionAuth);

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.message === 'Origin not allowed') return res.status(403).json({ error: 'Origin not allowed' });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Upload exceeds the configured plan size limit.' });
  if (err.name === 'MulterError' || /Only JPG, PNG, WebP images and PDF files/.test(err.message || ''))
    return res.status(400).json({ error: err.message });
  console.error(JSON.stringify({ message: 'Unhandled API error', instance_id: instance.id, error: err.message }));
  res.status(500).json({ error: 'Unexpected server error' });
});

const port = Number(process.env.PORT || 8080);

async function initializeDatabaseWithBackoff() {
  let attempt = 0;
  while (!process.exitCode) {
    try {
      if (instance.runMigrations) {
        await migrate();
      } else {
        const schema = await pool.query('SELECT version FROM schema_migrations ORDER BY applied_at DESC LIMIT 1');
        if (!schema.rowCount) throw new Error('Primary schema migration has not completed yet.');
      }
      console.log(JSON.stringify({
        message: 'Database initialization complete',
        instance_id: instance.id,
        migrations: instance.runMigrations ? 'on' : 'off'
      }));
      return;
    } catch (error) {
      attempt += 1;
      const delayMs = Math.min(30000, 1000 * (2 ** Math.min(attempt - 1, 5)));
      console.error(JSON.stringify({
        message: 'Database initialization failed; retrying',
        instance_id: instance.id,
        attempt,
        retry_in_ms: delayMs,
        error: error.message
      }));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

const server = app.listen(port, () => {
  console.log(JSON.stringify({
    message: 'VERALO API process listening',
    instance_id: instance.id,
    role: instance.role,
    version: instance.version,
    migrations: instance.runMigrations ? 'on' : 'off'
  }));
  initializeDatabaseWithBackoff().catch((error) => {
    console.error('Database initialization loop stopped:', error.message);
  });
});

async function shutdown(signal) {
  console.log(`${signal} received by ${instance.id}; shutting down.`);
  server.close(async () => {
    await pool.end().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 15000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
