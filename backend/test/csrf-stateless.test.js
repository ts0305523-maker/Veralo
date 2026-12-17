'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { issueCsrf, csrfProtection } = require('../src/middleware/csrf');

test('a CSRF token issued by one instance verifies without process-local state', () => {
  process.env.NODE_ENV = 'production';
  process.env.AUTH_COOKIES = 'true';
  process.env.FRONTEND_ORIGIN = 'https://app.example.test';

  let issued;
  const response = {
    cookie(name, value) {
      if (name === 'csrf_token') issued = value;
    }
  };
  const token = issueCsrf(response);
  assert.equal(issued, token);

  let continued = false;
  const request = {
    method: 'POST',
    cookies: { access_token: 'signed-cookie', csrf_token: token },
    get(name) {
      if (name === 'X-CSRF-Token') return token;
      if (name === 'Origin') return 'https://app.example.test';
      return undefined;
    }
  };
  const result = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };

  csrfProtection(request, result, () => { continued = true; });
  assert.equal(continued, true);
});
