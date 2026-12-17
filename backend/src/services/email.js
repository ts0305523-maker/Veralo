const nodemailer = require('nodemailer');

function configured() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER &&
    process.env.SMTP_PASS && process.env.EMAIL_FROM);
}
let transporter;
function getTransport() {
  if (!configured()) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: Number(process.env.SMTP_PORT || 587) === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    });
  }
  return transporter;
}
async function sendMail({ to, subject, text, html }) {
  const t = getTransport();
  if (!t) {
    const e = new Error('Email delivery is not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS and EMAIL_FROM.');
    e.code = 'SMTP_NOT_CONFIGURED';
    throw e;
  }
  return t.sendMail({ from: process.env.EMAIL_FROM, to, subject, text, html });
}
function emailStatus() {
  return { configured: configured(), provider: configured() ? 'smtp' : null };
}
module.exports = { sendMail, emailStatus };
