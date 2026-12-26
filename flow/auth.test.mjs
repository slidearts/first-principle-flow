import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer, startServer } from '../server.mjs';
import { hashPassword } from './auth.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}
async function startAuthedApp(t, env) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-auth-test-'));
  t.after(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {} });
  const server = createAppServer({ env: Object.assign({ FLOW_DATA_DIR: dataDir, FLOW_LOCAL_AUTH: '0', FLOW_CLI_DETECT: '0' }, env) });
  const port = await listen(server);
  t.after(async () => { await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); }); });
  return { baseUrl: `http://127.0.0.1:${port}`, dataDir };
}

test('single-user auth protects app, API and MCP; login cookie and bearer token work', async t => {
  const { baseUrl, dataDir } = await startAuthedApp(t, {
    FLOW_AUTH_USER: 'admin',
    FLOW_AUTH_PASSWORD: 'correct horse battery staple',
    FLOW_API_TOKEN: 'test-api-token-123456',
    FLOW_SESSION_SECRET: 'test-session-secret-0123456789abcdef0123456789abcdef'
  });

  const health = await fetch(baseUrl + '/healthz');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const page = await fetch(baseUrl + '/', { redirect: 'manual' });
  assert.equal(page.status, 302);
  assert.match(page.headers.get('location'), /^\/login\?next=/);
  const loginPage = await fetch(baseUrl + '/login');
  assert.equal(loginPage.status, 200);
  assert.match(await loginPage.text(), /Single-user sign in/);

  const unauthApi = await fetch(baseUrl + '/api/flow/providers');
  assert.equal(unauthApi.status, 401);
  assert.equal((await unauthApi.json()).error.code, 'unauthorized');
  const unauthMcp = await fetch(baseUrl + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
  assert.equal(unauthMcp.status, 401);

  const wrong = await fetch(baseUrl + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'wrong' }) });
  assert.equal(wrong.status, 401);
  assert.equal((await wrong.json()).error.code, 'invalid_credentials');

  const login = await fetch(baseUrl + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'correct horse battery staple' }) });
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  assert.equal(loginBody.ok, true);
  assert.equal(loginBody.user, 'admin');
  const setCookie = login.headers.get('set-cookie') || '';
  assert.match(setCookie, /fpc_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  const cookie = setCookie.split(';')[0];

  const authedPage = await fetch(baseUrl + '/', { headers: { Cookie: cookie }, redirect: 'manual' });
  assert.equal(authedPage.status, 200);
  const legacy = await fetch(baseUrl + '/flow.html', { headers: { Cookie: cookie }, redirect: 'manual' });
  assert.equal(legacy.status, 302);
  assert.equal(legacy.headers.get('location'), '/');
  assert.match(authedPage.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const providers = await fetch(baseUrl + '/api/flow/providers', { headers: { Cookie: cookie } });
  assert.equal(providers.status, 200);

  const csrf = await fetch(baseUrl + '/api/flow/cases/sync', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ caseId: 'x', state: { nodes: [] } })
  });
  assert.equal(csrf.status, 403);
  assert.equal((await csrf.json()).error.code, 'csrf_blocked');

  const rpcBody = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } };
  const bearerMcp = await fetch(baseUrl + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer test-api-token-123456' }, body: JSON.stringify(rpcBody) });
  assert.equal(bearerMcp.status, 200);
  assert.equal((await bearerMcp.json()).result.serverInfo.name, 'first-principles-flow');
  const wrongBearer = await fetch(baseUrl + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' }, body: JSON.stringify(rpcBody) });
  assert.equal(wrongBearer.status, 401);

  const logout = await fetch(baseUrl + '/api/auth/logout', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie') || '', /Max-Age=0/);
  // Logout clears the cookie and revokes that session server-side.
  const afterLogout = await fetch(baseUrl + '/api/flow/providers', { headers: { Cookie: cookie } });
  assert.equal(afterLogout.status, 401);
  const status = await fetch(baseUrl + '/api/auth/status');
  const statusBody = await status.json();
  assert.equal(statusBody.authEnabled, true);
  assert.equal(statusBody.authenticated, false);
});

test('password hashes work for login and changing credentials invalidates old sessions', async t => {
  const hash = await hashPassword('hashed-password-123');
  assert.match(hash, /^scrypt\$/);
  const env = {
    FLOW_AUTH_USER: 'owner',
    FLOW_AUTH_PASSWORD_HASH: hash,
    FLOW_API_TOKEN: 'token-one',
    FLOW_SESSION_SECRET: 'fixed-test-secret-abcdefghijklmnopqrstuvwxyz0123456789'
  };
  const { baseUrl } = await startAuthedApp(t, env);
  const login = await fetch(baseUrl + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'hashed-password-123' }) });
  assert.equal(login.status, 200);
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const second = await startAuthedApp(t, Object.assign({}, env, { FLOW_AUTH_PASSWORD: 'new-password-456', FLOW_AUTH_PASSWORD_HASH: '' }));
  const oldSession = await fetch(second.baseUrl + '/api/auth/status', { headers: { Cookie: cookie } });
  const oldSessionBody = await oldSession.json();
  assert.equal(oldSessionBody.authenticated, false);
});

test('first visit creates the admin account and the password can be changed', async t => {
  const { baseUrl, dataDir } = await startAuthedApp(t, {});
  const health = await fetch(baseUrl + '/healthz');
  assert.equal((await health.json()).setupRequired, true);

  const page = await fetch(baseUrl + '/', { redirect: 'manual' });
  assert.equal(page.status, 302);
  assert.match(page.headers.get('location'), /^\/setup\?next=/);
  const setupPage = await fetch(baseUrl + '/setup');
  assert.equal(setupPage.status, 200);
  assert.match(await setupPage.text(), /Create the admin account/);

  const blocked = await fetch(baseUrl + '/api/flow/providers');
  assert.equal(blocked.status, 401);

  const short = await fetch(baseUrl + '/api/auth/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'short', confirm: 'short' })
  });
  assert.equal(short.status, 400);

  const created = await fetch(baseUrl + '/api/auth/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'first-password-1', confirm: 'first-password-1' })
  });
  assert.equal(created.status, 200);
  const cookie = created.headers.get('set-cookie').split(';')[0];
  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'admin.json'), 'utf8'));
  assert.equal(stored.user, 'admin');
  assert.match(stored.passwordHash, /^scrypt\$/);
  assert.equal(JSON.stringify(stored).includes('first-password-1'), false);

  const again = await fetch(baseUrl + '/api/auth/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'other', password: 'another-password', confirm: 'another-password' })
  });
  assert.equal(again.status, 409);

  const changed = await fetch(baseUrl + '/api/auth/password', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ currentPassword: 'first-password-1', newPassword: 'second-password-2', confirm: 'second-password-2' })
  });
  assert.equal(changed.status, 200);
  const oldSession = await fetch(baseUrl + '/api/auth/status', { headers: { Cookie: cookie } });
  assert.equal((await oldSession.json()).authenticated, false);

  const oldLogin = await fetch(baseUrl + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'first-password-1' })
  });
  assert.equal(oldLogin.status, 401);
  const newLogin = await fetch(baseUrl + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'second-password-2' })
  });
  assert.equal(newLogin.status, 200);
});

test('non-loopback binding requires authentication credentials', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-auth-bind-'));
  try {
    assert.throws(
      () => startServer({ env: { FLOW_DATA_DIR: dataDir, FLOW_LOCAL_AUTH: '0' }, port: 0, host: '0.0.0.0' }),
      /Refusing to bind non-loopback HOST without authentication/
    );
  } finally {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
});
