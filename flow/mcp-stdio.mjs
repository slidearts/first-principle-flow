#!/usr/bin/env node
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

try { process.loadEnvFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env')); } catch { /* optional .env */ }

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : '';
}
const explicit = argValue('--url') || argValue('--mcp-url');
const envUrl = process.env.FLOW_MCP_URL || '';
const serverUrl = process.env.FLOW_SERVER_URL || '';
const endpoint = explicit || envUrl || (serverUrl ? serverUrl.replace(/\/+$/, '') + '/mcp' : 'http://127.0.0.1:4173/mcp');
const token = argValue('--token') || process.env.FLOW_API_TOKEN || '';

function write(message) { process.stdout.write(JSON.stringify(message) + '\n'); }

async function forward(line) {
  let parsed;
  try { parsed = JSON.parse(line); }
  catch (error) {
    write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } });
    return;
  }
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: Object.assign(
        { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
        token ? { 'Authorization': 'Bearer ' + token } : {}
      ),
      body: line
    });
    if (res.status === 202 || res.status === 204) return;
    const text = await res.text();
    if (!res.ok) {
      let payload = null;
      try { payload = JSON.parse(text); } catch { /* ignore */ }
      const message = res.status === 401
        ? 'MCP authentication required. Set FLOW_API_TOKEN (or --token) to match the server.'
        : ((payload && payload.error && payload.error.message) || ('Flow MCP endpoint returned HTTP ' + res.status + '.'));
      const hasId = parsed && Object.prototype.hasOwnProperty.call(parsed, 'id');
      if (hasId) write({ jsonrpc: '2.0', id: parsed.id, error: { code: -32001, message } });
      return;
    }
    if (!text.trim()) return;
    // Pass through JSON-RPC replies (single or batch).
    process.stdout.write(text.trim() + '\n');
  } catch (error) {
    write({
      jsonrpc: '2.0', id: parsed && parsed.id !== undefined ? parsed.id : null,
      error: { code: -32000, message: 'Cannot reach First Principle Flow at ' + endpoint + '. Start the app server (npm start) or set FLOW_MCP_URL.' }
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) {
  if (!line.trim()) continue;
  await forward(line);
}
