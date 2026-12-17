'use strict';

const crypto = require('node:crypto');

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function edgeLock(req, res, next) {
  const instance = require('../config/instance');
  res.setHeader('X-Instance-Id', instance.id);
  if (!instance.edgeLock) return next();

  if (['/health', '/ready'].includes(req.path)) return next();
  const expected = process.env.EDGE_SHARED_SECRET || '';
  const supplied = req.get('X-Edge-Secret') || '';
  if (!expected || !safeEqual(supplied, expected)) {
    return res.status(403).json({ error: 'Request must pass through the configured edge proxy.' });
  }

  // Trust Cloudflare's client IP only after authenticating the edge secret.
  const cloudflareIp = req.get('CF-Connecting-IP');
  if (cloudflareIp) {
    req.clientIp = cloudflareIp;
    Object.defineProperty(req, 'ip', {
      configurable: true,
      enumerable: true,
      value: cloudflareIp
    });
  }
  next();
}

module.exports = { edgeLock, safeEqual };
