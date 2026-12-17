const r = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { pool } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { hashToken, randomToken } = require('../security/crypto');
const { sendMail, emailStatus } = require('../services/email');
const crypto = require('crypto');
const speakeasy = require('speakeasy');
const QRCode = require('qrcode');
const rateLimit = require('express-rate-limit');
const { encrypt, decrypt } = require('../security/crypto');
const { normalizePhone, checkLineType, requestCode, checkCode } = require('../services/phone-verify');
const { consume, isFeatureEnabled } = require('../services/plans');
const { enabled: cookieAuthEnabled, issueCsrf } = require('../middleware/csrf');
const { issueSession, cookieOptions, REFRESH_DAYS } = require('../services/auth-tokens');

const credSchema = z.object({
  email: z.string().email().max(254).transform(x => x.toLowerCase().trim()),
  password: z.string().min(10).max(128)
});

async function sign(user, req, res) {
  const session=await issueSession(user,req);
  if(cookieAuthEnabled()){
    res.cookie('access_token',session.accessToken,cookieOptions(15*60*1000));
    res.cookie('refresh_token',session.refreshToken,{...cookieOptions(REFRESH_DAYS*86400000)});
    issueCsrf(res);
  }
  return session.accessToken;
}

function normalizeEmail(email){const [local,domain]=String(email).toLowerCase().trim().split('@');if(['gmail.com','googlemail.com'].includes(domain))return `${local.split('+')[0].replace(/\./g,'')}@gmail.com`;return `${local}@${domain}`;}
function authResponse(res, token, user, extra={}) {
  if (cookieAuthEnabled()) {
    return res.json({ user, ...extra });
  }
  return res.json({ token, user, ...extra });
}

// Register
r.post('/register', rateLimit({windowMs:60*60*1000,limit:5,standardHeaders:'draft-7',legacyHeaders:false}), async (req, res) => {
  const p = credSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'Valid email and password (min 10 chars) required' });
  const normalizedEmail=normalizeEmail(p.data.email);
  const blocked=(process.env.DISPOSABLE_EMAIL_DOMAINS||'mailinator.com,tempmail.com,10minutemail.com,guerrillamail.com').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
  if(blocked.includes(p.data.email.split('@')[1]))return res.status(400).json({error:'Disposable email domains cannot be used for registration'});
  const country = String(req.body.country_code || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) return res.status(400).json({ error: 'Select a country before creating the account' });
  const countryExists = await pool.query('SELECT 1 FROM country_packs WHERE code=$1 AND active=TRUE',[country]);
  if (!countryExists.rowCount) return res.status(400).json({ error: 'Unsupported country pack' });
  try {
    const hash = await bcrypt.hash(p.data.password, 12);
    const q = await pool.query(
      `INSERT INTO users(email,email_normalized,password_hash,country_code,plan,subscription_status,trial_started_at,trial_ends_at)
       VALUES($1,$2,$3,$4,'free','inactive',NULL,NULL)
       RETURNING id,email,role,plan,country_code,language,email_verified,subscription_status,trial_ends_at`,
      [p.data.email, normalizedEmail, hash, country]
    );
    const user = q.rows[0];
    // create verification token (email sending is optional until SMTP configured)
    const raw = randomToken();
    await pool.query(
      `INSERT INTO email_verification_tokens(user_id, token_hash, expires_at)
       VALUES($1,$2, NOW() + INTERVAL '48 hours')`,
      [user.id, hashToken(raw)]
    );
    let verificationSent = false;
    if (emailStatus().configured) {
      const link = `${(process.env.FRONTEND_BASE_URL || process.env.FRONTEND_ORIGIN).replace(/\/$/, '')}/verify-email.html?token=${encodeURIComponent(raw)}`;
      try {
        await sendMail({ to: user.email, subject: `Verify your ${process.env.BRAND_NAME||'VERALO'} account`,
          text: `Verify your email using this link: ${link}\nThis link expires in 48 hours.`,
          html: `<p>Verify your email:</p><p><a href="${link}">Verify email</a></p><p>This link expires in 48 hours.</p>` });
        verificationSent = true;
      } catch (mailError) { console.error('Verification email delivery failed:', mailError.code || mailError.message); }
    }
    const token = await sign(user,req,res);
    res.status(201);
    authResponse(res, token, user, { verificationSent,
      message: verificationSent ? 'Account created on the Free plan. Verify your email; phone verification is required before starting a trial.' : 'Account created on the Free plan. Email delivery is not configured; ask the administrator to configure SMTP.' });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Account already exists' });
    console.error(e);
    res.status(500).json({ error: 'Registration failed' });
  }
});

// Login
r.post('/login', async (req, res) => {
  const p = credSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'Invalid email or password' });
  const q = await pool.query('SELECT * FROM users WHERE email=$1', [p.data.email]);
  const u = q.rows[0];
  if (!u || !(await bcrypt.compare(p.data.password, u.password_hash))) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  if(u.suspended_at)return res.status(403).json({error:'Account suspended. Contact the administrator.'});
  if(u.mfa_enabled) {
    const challengeId=crypto.randomUUID();
    await pool.query("INSERT INTO mfa_challenges(token_id,user_id,expires_at) VALUES($1,$2,NOW()+INTERVAL '5 minutes')",[challengeId,u.id]);
    const challenge=jwt.sign({sub:u.id,jti:challengeId,purpose:'mfa-login'},process.env.JWT_SECRET,{expiresIn:'5m',issuer:'project-zero-x'});
    return res.json({mfa_required:true,challenge_token:challenge});
  }
  const token=await sign(u,req,res); authResponse(res,token,{id:u.id,email:u.email,role:u.role,plan:u.plan,country_code:u.country_code,language:u.language,email_verified:u.email_verified,subscription_status:u.subscription_status});
});

// Me
r.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

// Request password reset
r.post('/forgot-password', async (req, res) => {
  const parsedEmail = z.string().email().max(254).safeParse(req.body?.email);
  if (!parsedEmail.success) return res.status(400).json({ error: 'Valid email required' });
  const email = parsedEmail.data.toLowerCase().trim();
  const q = await pool.query('SELECT id FROM users WHERE email=$1', [email]);
  // always return success to avoid email enumeration
  if (q.rows[0]) {
    const raw = randomToken();
    await pool.query(
      `INSERT INTO password_reset_tokens(user_id, token_hash, expires_at)
       VALUES($1,$2, NOW() + INTERVAL '1 hour')`,
      [q.rows[0].id, hashToken(raw)]
    );
    if (emailStatus().configured) {
      const link = `${(process.env.FRONTEND_BASE_URL || process.env.FRONTEND_ORIGIN).replace(/\/$/, '')}/reset-password.html?token=${encodeURIComponent(raw)}`;
      try {
        await sendMail({ to: email, subject: `Reset your ${process.env.BRAND_NAME||'VERALO'} password`,
          text: `Reset your password using this link: ${link}\nThis link expires in one hour.`,
          html: `<p>Reset your password:</p><p><a href="${link}">Reset password</a></p><p>This link expires in one hour.</p>` });
      } catch (mailError) { console.error('Password reset email delivery failed:', mailError.code || mailError.message); }
    }
  }
  res.json({ message: 'If the account exists, a reset link was sent' });
});

// Reset password. Token consumption and password update are atomic.
r.post('/reset-password', async (req, res) => {
  const schema = z.object({ token: z.string().min(32).max(256), password: z.string().min(10).max(128) });
  const p = schema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'Valid token and new password (10–128 characters) required' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const q = await client.query(
      `SELECT * FROM password_reset_tokens WHERE token_hash=$1 AND used_at IS NULL
       AND expires_at>NOW() ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [hashToken(p.data.token)]
    );
    const row = q.rows[0];
    if (!row) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Invalid or expired token' }); }
    const hash = await bcrypt.hash(p.data.password, 12);
    await client.query('UPDATE users SET password_hash=$1,updated_at=NOW() WHERE id=$2', [hash, row.user_id]);
    await client.query('UPDATE password_reset_tokens SET used_at=NOW() WHERE id=$1', [row.id]);
    await client.query('UPDATE user_sessions SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL', [row.user_id]);
    await client.query('COMMIT');
    res.json({ message: 'Password updated. You can log in now.' });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally { client.release(); }
});

// Verify email using the one-time token sent at registration.
r.post('/verify-email', async (req, res) => {
  const token = String(req.body?.token || '');
  if (token.length < 32 || token.length > 256) return res.status(400).json({ error: 'Invalid or expired verification link' });
  const q = await pool.query(
    `UPDATE email_verification_tokens SET used_at=NOW()
     WHERE id=(SELECT id FROM email_verification_tokens WHERE token_hash=$1 AND used_at IS NULL
       AND expires_at>NOW() ORDER BY created_at DESC LIMIT 1)
     RETURNING user_id`,
    [hashToken(token)]
  );
  if (!q.rows[0]) return res.status(400).json({ error: 'Invalid or expired verification link' });
  await pool.query(`UPDATE users SET email_verified=TRUE,plan=CASE WHEN phone_verified_at IS NOT NULL AND subscription_status IS DISTINCT FROM 'trialing' THEN 'professional' ELSE plan END,subscription_status=CASE WHEN phone_verified_at IS NOT NULL AND subscription_status IS DISTINCT FROM 'trialing' THEN 'trialing' ELSE subscription_status END,trial_started_at=CASE WHEN phone_verified_at IS NOT NULL AND subscription_status IS DISTINCT FROM 'trialing' THEN NOW() ELSE trial_started_at END,trial_ends_at=CASE WHEN phone_verified_at IS NOT NULL AND subscription_status IS DISTINCT FROM 'trialing' THEN NOW()+($2||' days')::interval ELSE trial_ends_at END,updated_at=NOW() WHERE id=$1`, [q.rows[0].user_id,String(Number(process.env.TRIAL_DAYS||3))]);
  res.json({ message: 'Email verified.' });
});

// Update profile / settings
r.patch('/settings', requireAuth, async (req, res) => {
  const { country_code, language } = req.body;
  const fields = [];
  const vals = [];
  let i = 1;
  if (country_code) {
    const code = String(country_code).toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) return res.status(400).json({error:'Invalid country code'});
    const supported=await pool.query('SELECT 1 FROM country_packs WHERE code=$1 AND active=TRUE',[code]);if(!supported.rowCount)return res.status(400).json({error:'Unsupported country pack'});
    fields.push(`country_code=$${i++}`); vals.push(code);
  }
  if (language) {
    const lang = String(language).toLowerCase();
    if (!['en','sw','pl','fr','ar'].includes(lang)) return res.status(400).json({ error: 'Unsupported language' });
    fields.push(`language=$${i++}`); vals.push(lang);
  }
  if (!fields.length) return res.status(400).json({ error: 'Nothing to update' });
  fields.push('updated_at=NOW()');
  vals.push(req.user.id);
  const q = await pool.query(
    `UPDATE users SET ${fields.join(',')} WHERE id=$${i} RETURNING id, email, role, plan, country_code, language, email_verified`,
    vals
  );
  res.json({ user: q.rows[0] });
});


r.post('/mfa/setup',requireAuth,async(req,res)=>{
 if(req.user.mfa_enabled)return res.status(409).json({error:'MFA is already enabled. Disable it before replacing the authenticator.'});
 const secret=speakeasy.generateSecret({name:`${process.env.BRAND_NAME||'VERALO'} (${req.user.email})`,length:20});
 await pool.query('UPDATE users SET mfa_pending_secret_enc=$1 WHERE id=$2',[encrypt(secret.base32),req.user.id]);
 const qr=await QRCode.toDataURL(secret.otpauth_url);
 res.json({secret:secret.base32,otpauth_url:secret.otpauth_url,qr_data_url:qr,expires:'Enable MFA after scanning and confirming a code. Do not share the secret or QR.'});
});
r.post('/mfa/enable',requireAuth,async(req,res)=>{
 const code=String(req.body?.code||'');
 const q=await pool.query('SELECT mfa_pending_secret_enc FROM users WHERE id=$1',[req.user.id]);
 if(!q.rows[0]?.mfa_pending_secret_enc)return res.status(400).json({error:'Start MFA setup first.'});
 const secret=decrypt(q.rows[0].mfa_pending_secret_enc);
 if(!speakeasy.totp.verify({secret,encoding:'base32',token:code,window:1}))return res.status(400).json({error:'Invalid authenticator code.'});
 const backups=Array.from({length:8},()=>crypto.randomBytes(16).toString('hex'));
 await pool.query('UPDATE users SET mfa_enabled=TRUE,mfa_secret_enc=$1,mfa_pending_secret_enc=NULL,mfa_backup_hashes=$2 WHERE id=$3',
 [encrypt(secret),JSON.stringify(backups.map(x=>crypto.createHash('sha256').update(x).digest('hex'))),req.user.id]);
 await pool.query('UPDATE reviewer_profiles SET totp_enabled=TRUE WHERE user_id=$1',[req.user.id]);
 await pool.query('UPDATE user_sessions SET revoked_at=NOW() WHERE user_id=$1 AND token_id<>$2 AND revoked_at IS NULL',[req.user.id,req.sessionId]);
 res.json({enabled:true,backup_codes:backups,message:'Store these backup codes offline. They will not be shown again.'});
});
r.post('/mfa/disable',requireAuth,async(req,res)=>{
 const code=String(req.body?.code||'');const q=await pool.query('SELECT mfa_secret_enc FROM users WHERE id=$1',[req.user.id]);
 if(!q.rows[0]?.mfa_secret_enc)return res.status(400).json({error:'MFA is not enabled.'});
 const secret=decrypt(q.rows[0].mfa_secret_enc);
 if(!speakeasy.totp.verify({secret,encoding:'base32',token:code,window:1}))return res.status(403).json({error:'Authenticator code invalid.'});
 await pool.query('UPDATE users SET mfa_enabled=FALSE,mfa_secret_enc=NULL,mfa_pending_secret_enc=NULL,mfa_backup_hashes=$1 WHERE id=$2',['[]',req.user.id]);
 await pool.query('UPDATE user_sessions SET revoked_at=NOW() WHERE user_id=$1 AND token_id<>$2 AND revoked_at IS NULL',[req.user.id,req.sessionId]);
 res.json({disabled:true});
});
r.post('/mfa/verify-login',rateLimit({windowMs:15*60*1000,limit:8,standardHeaders:'draft-7',legacyHeaders:false}),async(req,res)=>{
 const token=String(req.body?.challenge_token||''),code=String(req.body?.code||'');
 let payload;try{payload=jwt.verify(token,process.env.JWT_SECRET,{issuer:'project-zero-x'});}catch{return res.status(401).json({error:'Challenge expired. Sign in again.'});}
 if(payload.purpose!=='mfa-login'||!payload.jti||!payload.sub)return res.status(401).json({error:'Invalid MFA challenge.'});
 const client=await pool.connect();
 try {
  await client.query('BEGIN');
  const challenge=await client.query('SELECT token_id FROM mfa_challenges WHERE token_id=$1 AND user_id=$2 AND used_at IS NULL AND expires_at>NOW() FOR UPDATE',[payload.jti,payload.sub]);
  if(!challenge.rows[0]){await client.query('ROLLBACK');return res.status(401).json({error:'MFA challenge expired or already used.'});}
  const q=await client.query('SELECT * FROM users WHERE id=$1 AND mfa_enabled=TRUE AND suspended_at IS NULL FOR UPDATE',[payload.sub]);
  if(!q.rows[0]){await client.query('ROLLBACK');return res.status(401).json({error:'MFA account not found.'});}
  const u=q.rows[0],secret=decrypt(u.mfa_secret_enc);
  let valid=speakeasy.totp.verify({secret,encoding:'base32',token:code,window:1});
  if(!valid){
   const digest=crypto.createHash('sha256').update(code).digest('hex');
   const hashes=u.mfa_backup_hashes||[],idx=hashes.indexOf(digest);
   if(idx>=0){hashes.splice(idx,1);await client.query('UPDATE users SET mfa_backup_hashes=$1 WHERE id=$2',[JSON.stringify(hashes),u.id]);valid=true;}
  }
  if(!valid){await client.query('ROLLBACK');return res.status(401).json({error:'Invalid authenticator or backup code.'});}
  await client.query('UPDATE mfa_challenges SET used_at=NOW() WHERE token_id=$1',[payload.jti]);
  await client.query('COMMIT');
  const authToken=await sign(u,req,res); authResponse(res,authToken,{id:u.id,email:u.email,role:u.role,plan:u.plan,country_code:u.country_code,language:u.language,email_verified:u.email_verified,subscription_status:u.subscription_status});
 } catch(e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
});

r.post('/reviewer/accept',rateLimit({windowMs:15*60*1000,limit:5,standardHeaders:'draft-7',legacyHeaders:false}),async(req,res)=>{const p=z.object({token:z.string().min(32).max(256),password:z.string().min(10).max(128),qualification:z.string().min(3).max(500),terms_acknowledged:z.literal(true)}).safeParse(req.body||{});if(!p.success)return res.status(400).json({error:'Valid invitation, password, qualification and terms acknowledgement required'});const c=await pool.connect();try{await c.query('BEGIN');const invite=await c.query('SELECT * FROM reviewer_invites WHERE token_hash=$1 AND accepted_at IS NULL AND expires_at>NOW() FOR UPDATE',[hashToken(p.data.token)]);if(!invite.rowCount){await c.query('ROLLBACK');return res.status(400).json({error:'Invitation expired or already used'});}const email=invite.rows[0].email.toLowerCase();const reviewerCountry=String(invite.rows[0].country_codes?.[0]||'').toUpperCase();if(!/^[A-Z]{2}$/.test(reviewerCountry)){await c.query('ROLLBACK');return res.status(400).json({error:'Reviewer invitation has no valid country scope'});}const hash=await bcrypt.hash(p.data.password,12);const user=await c.query(`INSERT INTO users(email,email_normalized,password_hash,role,plan,email_verified,subscription_status,country_code) VALUES($1,$2,$3,'reviewer','free',TRUE,'inactive',$4) RETURNING id,email,role,plan,country_code`,[email,normalizeEmail(email),hash,reviewerCountry]);await c.query(`INSERT INTO reviewer_profiles(user_id,qualification,jurisdictions,terms_acknowledged_at) VALUES($1,$2,$3,NOW())`,[user.rows[0].id,p.data.qualification,invite.rows[0].country_codes]);for(const code of invite.rows[0].country_codes)await c.query('INSERT INTO reviewer_scopes(reviewer_user_id,country_code) VALUES($1,$2) ON CONFLICT DO NOTHING',[user.rows[0].id,code]);await c.query('UPDATE reviewer_invites SET accepted_at=NOW() WHERE id=$1',[invite.rows[0].id]);await c.query('COMMIT');res.status(201).json({created:true,user:user.rows[0],message:'Reviewer account created. Set up authenticator MFA before reviewer access is enabled.'});}catch(e){await c.query('ROLLBACK');if(e.code==='23505')return res.status(409).json({error:'Account already exists'});throw e;}finally{c.release();}});

// Phone verification is required before a Professional trial can begin.
r.post('/phone/send',requireAuth,rateLimit({windowMs:15*60*1000,limit:3,standardHeaders:'draft-7',legacyHeaders:false}),async(req,res)=>{
 try{const phone=normalizePhone(req.body?.phone,req.user.country_code);const hash=crypto.createHash('sha256').update(phone).digest('hex');const enc=encrypt(phone);const limit=await pool.query('SELECT * FROM phone_rate_limits WHERE phone_hash=$1',[hash]);if(limit.rows[0]?.locked_until&&new Date(limit.rows[0].locked_until)>new Date())return res.status(429).json({error:'This phone number is temporarily rate-limited'});if(limit.rows[0]&&Date.now()-new Date(limit.rows[0].window_started_at).getTime()<15*60*1000&&Number(limit.rows[0].request_count)>=3)return res.status(429).json({error:'Too many verification requests for this phone number'});await checkLineType(phone);const old=await pool.query('SELECT created_at FROM phone_verification_attempts WHERE user_id=$1',[req.user.id]);if(old.rows[0]&&Date.now()-new Date(old.rows[0].created_at).getTime()<60000)return res.status(429).json({error:'Wait before requesting another verification code'});await requestCode(phone);await pool.query(`INSERT INTO phone_rate_limits(phone_hash,request_count,window_started_at,locked_until,updated_at) VALUES($1,1,NOW(),NULL,NOW()) ON CONFLICT(phone_hash) DO UPDATE SET request_count=CASE WHEN phone_rate_limits.window_started_at<NOW()-INTERVAL '15 minutes' THEN 1 ELSE phone_rate_limits.request_count+1 END,window_started_at=CASE WHEN phone_rate_limits.window_started_at<NOW()-INTERVAL '15 minutes' THEN NOW() ELSE phone_rate_limits.window_started_at END,updated_at=NOW()`,[hash]);await pool.query(`INSERT INTO phone_verification_attempts(user_id,phone_hash,phone_enc,attempts,expires_at) VALUES($1,$2,$3,0,NOW()+INTERVAL '10 minutes') ON CONFLICT(user_id) DO UPDATE SET phone_hash=EXCLUDED.phone_hash,phone_enc=EXCLUDED.phone_enc,attempts=0,expires_at=EXCLUDED.expires_at,created_at=NOW()`,[req.user.id,hash,enc]);res.json({sent:true,expires_in_seconds:600});}catch(e){res.status(400).json({error:e.message});}
});
r.post('/phone/verify',requireAuth,rateLimit({windowMs:15*60*1000,limit:8,standardHeaders:'draft-7',legacyHeaders:false}),async(req,res)=>{
 const code=String(req.body?.code||'');if(!/^\d{4,10}$/.test(code))return res.status(400).json({error:'Enter the verification code'});const a=await pool.query('SELECT * FROM phone_verification_attempts WHERE user_id=$1 AND expires_at>NOW()',[req.user.id]);if(!a.rowCount)return res.status(400).json({error:'Verification request expired'});if(a.rows[0].attempts>=5)return res.status(429).json({error:'Too many verification attempts'});await pool.query('UPDATE phone_verification_attempts SET attempts=attempts+1 WHERE user_id=$1',[req.user.id]);const rate=await pool.query('SELECT phone_hash FROM phone_verification_attempts WHERE user_id=$1',[req.user.id]);if(rate.rows[0])await pool.query(`UPDATE phone_rate_limits SET locked_until=CASE WHEN $2>=5 THEN NOW()+INTERVAL '30 minutes' ELSE locked_until END,updated_at=NOW() WHERE phone_hash=$1`,[rate.rows[0].phone_hash,Number(a.rows[0].attempts)+1]);const phone=decrypt(a.rows[0].phone_enc);let ok=false;try{ok=await checkCode(phone,code);}catch(e){return res.status(502).json({error:e.message});}if(!ok)return res.status(400).json({error:'Verification code was not accepted'});
 const client=await pool.connect();try{await client.query('BEGIN');await client.query('INSERT INTO trial_phone_claims(phone_hash,user_id) VALUES($1,$2)',[a.rows[0].phone_hash,req.user.id]);const activated=await client.query(`UPDATE users SET phone_enc=$1,phone_hash=$2,phone_verified_at=NOW(),plan=CASE WHEN email_verified THEN 'professional' ELSE plan END,subscription_status=CASE WHEN email_verified THEN 'trialing' ELSE subscription_status END,trial_started_at=CASE WHEN email_verified THEN NOW() ELSE trial_started_at END,trial_ends_at=CASE WHEN email_verified THEN NOW()+($3||' days')::interval ELSE trial_ends_at END,updated_at=NOW() WHERE id=$4 RETURNING email_verified`,[a.rows[0].phone_enc,a.rows[0].phone_hash,String(Number(process.env.TRIAL_DAYS||3)),req.user.id]);await client.query('DELETE FROM phone_verification_attempts WHERE user_id=$1',[req.user.id]);await client.query('UPDATE phone_rate_limits SET locked_until=NULL,request_count=0,window_started_at=NOW() WHERE phone_hash=$1',[a.rows[0].phone_hash]);await client.query('COMMIT');res.json({verified:true,trial_started:!!activated.rows[0].email_verified,trial_days:activated.rows[0].email_verified?Number(process.env.TRIAL_DAYS||3):0,note:activated.rows[0].email_verified?'Phone verified and trial started.':'Phone verified. Verify your email to start the trial.'});}catch(e){await client.query('ROLLBACK');if(e.code==='23505')return res.status(409).json({error:'A trial has already been claimed with this phone number'});throw e;}finally{client.release();}
});
r.post('/trial/extend',requireAuth,async(req,res)=>{
 if(!(await isFeatureEnabled('TRIAL_EXTENSION_ENABLED')))return res.status(403).json({error:'Trial extension is disabled'});if(!req.user.email_verified||!req.user.phone_verified_at)return res.status(403).json({error:'Verified email and phone are required'});const u=await pool.query('SELECT trial_extension_used,subscription_status,trial_ends_at FROM users WHERE id=$1',[req.user.id]);if(u.rows[0].trial_extension_used||u.rows[0].subscription_status!=='trialing'||new Date(u.rows[0].trial_ends_at)<new Date())return res.status(409).json({error:'Trial extension is not available'});const docs=await pool.query("SELECT COUNT(*)::int AS n FROM documents WHERE user_id=$1 AND status IN ('extracted','validated','needs_review','approved','exported')",[req.user.id]);if(docs.rows[0].n<10)return res.status(400).json({error:'Process at least 10 documents to qualify'});const q=await pool.query(`UPDATE users SET trial_ends_at=trial_ends_at+INTERVAL '4 days',trial_extension_used=TRUE,updated_at=NOW() WHERE id=$1 AND trial_extension_used=FALSE RETURNING trial_ends_at`,[req.user.id]);if(!q.rowCount)return res.status(409).json({error:'Trial extension was already used'});res.json({extended:true,trial_ends_at:q.rows[0].trial_ends_at,days_added:4});
});
r.post('/trial/feedback',requireAuth,async(req,res)=>{const p=z.object({rating:z.number().int().min(1).max(5),comment:z.string().max(2000).optional()}).safeParse(req.body||{});if(!p.success)return res.status(400).json({error:'Rating must be 1–5'});await pool.query('INSERT INTO trial_feedback(user_id,rating,what_went_wrong) VALUES($1,$2,$3)',[req.user.id,p.data.rating,p.data.comment||null]);res.status(201).json({saved:true,note:'Feedback saved as a product signal.'});});
r.get('/sessions',requireAuth,async(req,res)=>{
 const q=await pool.query('SELECT token_id,created_at,last_seen_at,expires_at,user_agent,(token_id=$2) AS current FROM user_sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>NOW() ORDER BY created_at DESC',[req.user.id,req.sessionId]);
 res.json({sessions:q.rows});
});
r.delete('/sessions/:tokenId',requireAuth,async(req,res)=>{
 const q=await pool.query('UPDATE user_sessions SET revoked_at=NOW() WHERE token_id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING token_id',[req.params.tokenId,req.user.id]);
 if(!q.rows[0])return res.status(404).json({error:'Session not found'});
 res.json({revoked:true,current_session:req.params.tokenId===req.sessionId});
});
r.post('/logout',requireAuth,async(req,res)=>{
 await pool.query('UPDATE user_sessions SET revoked_at=NOW() WHERE token_id=$1 AND user_id=$2',[req.sessionId,req.user.id]);
 res.clearCookie('access_token',{httpOnly:true,secure:true,sameSite:'none',path:'/'});res.clearCookie('refresh_token',{httpOnly:true,secure:true,sameSite:'none',path:'/'});res.clearCookie('csrf_token',{secure:true,sameSite:'none',path:'/'});
 res.json({logged_out:true});
});
module.exports = r;
