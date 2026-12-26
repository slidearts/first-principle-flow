import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export const PROVIDER_ORDER = ['openai', 'anthropic', 'opencode-go', 'cursor', 'thinkingmachines'];

export const PROVIDER_DEFS = {
  'opencode-go': {
    id: 'opencode-go', name: 'OpenCode Go', tagline: 'OpenCode Go subscription · FX harness', kind: 'subscription',
    models: ['glm-5.4', 'minimax-m4', 'claude-haiku-5-5', 'gpt-6-luna', 'grok-4.7', 'kimi-k3.1-pro', 'qwen3.8-max', 'deepseek-v4.1-flash', 'muse-ember-1.1', 'gemini-4-argon', 'step-5']
  },
  cursor: {
    id: 'cursor', name: 'Cursor', tagline: 'Cursor subscription · local CLI or API key', kind: 'subscription',
    models: ['auto', 'composer-1', 'claude-opus-5.5', 'gpt-6-luna', 'gemini-4-argon', 'grok-4.7']
  },
  anthropic: {
    id: 'anthropic', name: 'Claude', tagline: 'Claude Pro / Max · local CLI or API key', kind: 'subscription',
    models: ['claude-opus-5.5', 'claude-sonnet-5.5', 'claude-haiku-5-5', 'claude-fable-5']
  },
  openai: {
    id: 'openai', name: 'OpenAI', tagline: 'OpenAI · API key', kind: 'api',
    models: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna', 'gpt-5.6-luna']
  },
  thinkingmachines: {
    id: 'thinkingmachines', name: 'Thinking Machines', tagline: 'Inkling via Tinker · free → paid Mini fallback', kind: 'api',
    models: ['Inkling 2 Mini (free)', 'Inkling 2 Mini', 'Inkling 2 Small']
  }
};

const THINKING_MODEL_MAP = {
  'Inkling 2 Mini (free)': 'thinkingmachines/Inkling-2-Mini:peft:65536:free',
  'Inkling 2 Mini': 'thinkingmachines/Inkling-2-Mini',
  'Inkling 2 Small': 'thinkingmachines/Inkling-2-Small'
};

const AUTO_ROLE_MODELS = {
  'opencode-go': { scout: 'claude-haiku-5-5', analyst: 'glm-5.4', challenger: 'grok-4.7', architect: 'kimi-k3.1-pro', operator: 'minimax-m4', decider: 'claude-haiku-5-5' },
  cursor: { scout: 'auto', analyst: 'auto', challenger: 'auto', architect: 'auto', operator: 'auto', decider: 'auto' },
  anthropic: { scout: 'claude-haiku-5-5', analyst: 'claude-sonnet-5.5', challenger: 'claude-opus-5.5', architect: 'claude-sonnet-5.5', operator: 'claude-haiku-5-5', decider: 'claude-opus-5.5' },
  openai: { scout: 'gpt-6-luna', analyst: 'gpt-6.3-astra', challenger: 'gpt-6.3-astra', architect: 'gpt-6-luna', operator: 'gpt-6-luna', decider: 'gpt-6.3-astra' },
  thinkingmachines: { scout: 'Inkling 2 Mini (free)', analyst: 'Inkling 2 Mini (free)', challenger: 'Inkling 2 Mini (free)', architect: 'Inkling 2 Mini (free)', operator: 'Inkling 2 Mini (free)', decider: 'Inkling 2 Mini (free)' }
};

class ProviderError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function writePrivateJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* ignore */ }
}
function binaryExistsOnPath(name, env) {
  const pathEnv = env.PATH || process.env.PATH || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch { /* keep looking */ }
    }
  }
  return null;
}
function readOpenCodeCliKey(env = process.env) {
  const dataHome = typeof env.XDG_DATA_HOME === 'string' && env.XDG_DATA_HOME.trim()
    ? env.XDG_DATA_HOME.trim()
    : path.join(os.homedir(), '.local', 'share');
  const auth = readJson(path.join(dataHome, 'opencode', 'auth.json'));
  if (auth) {
    for (const keyName of ['opencode-go', 'opencode-go-chat', 'opencode-go-responses', 'opencode-go-messages']) {
      const entry = auth[keyName];
      if (entry && typeof entry.key === 'string' && entry.key.trim()) return entry.key.trim();
    }
  }
  return '';
}

function stripAnsi(text) {
  return String(text || '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

function readTinkerConfigKey(env) {
  if (env.FLOW_TINKER_ENV === '0') return '';
  const file = typeof env.TINKER_ENV_PATH === 'string' && env.TINKER_ENV_PATH.trim()
    ? env.TINKER_ENV_PATH
    : path.join(os.homedir(), '.config', 'tinker', 'env');
  try {
    const raw = fs.readFileSync(file, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean || clean.startsWith('#') || !clean.includes('=')) continue;
      const idx = clean.indexOf('=');
      if (clean.slice(0, idx).trim() === 'TINKER_API_KEY') {
        const val = clean.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (val.length >= 8) return val;
      }
    }
  } catch { /* no config */ }
  return '';
}

export function createProviderRegistry({ dataDir, env = process.env }) {
  const configPath = path.join(dataDir, 'connections.json');
  const sessions = new Map();

  function loadConfig() {
    const cfg = readJson(configPath) || {};
    if (!cfg.providers || typeof cfg.providers !== 'object') cfg.providers = {};
    return cfg;
  }
  function saveConfig(cfg) { writePrivateJson(configPath, cfg); }

  function resolveCredential(id, allowDisabled = false) {
    const cfg = loadConfig().providers[id] || {};
    if (cfg.disabled && !allowDisabled) return null;
    const saved = typeof cfg.apiKey === 'string' && cfg.apiKey.trim() ? cfg.apiKey.trim() : '';
    if (id === 'opencode-go') {
      if (saved) return { apiKey: saved, source: 'saved-key' };
      if (typeof env.OPENCODE_GO_API_KEY === 'string' && env.OPENCODE_GO_API_KEY.trim()) return { apiKey: env.OPENCODE_GO_API_KEY.trim(), source: 'env' };
      if (env.FLOW_LOCAL_AUTH !== '0') {
        const local = readOpenCodeCliKey(env);
        if (local) return { apiKey: local, source: 'local-auth' };
      }
      return null;
    }
    if (id === 'openai') {
      if (saved) return { apiKey: saved, source: 'saved-key' };
      if (typeof env.OPENAI_API_KEY === 'string' && env.OPENAI_API_KEY.trim()) return { apiKey: env.OPENAI_API_KEY.trim(), source: 'env' };
      return null;
    }
    if (id === 'anthropic') {
      if (saved) return { apiKey: saved, source: 'saved-key' };
      if (typeof env.ANTHROPIC_API_KEY === 'string' && env.ANTHROPIC_API_KEY.trim()) return { apiKey: env.ANTHROPIC_API_KEY.trim(), source: 'env' };
      if (env.FLOW_CLI_DETECT !== '0') {
        const cli = binaryExistsOnPath('claude', env);
        if (cli) return { cliPath: cli, source: 'cli' };
      }
      return null;
    }
    if (id === 'cursor') {
      if (saved) return { apiKey: saved, source: 'saved-key' };
      if (typeof env.CURSOR_API_KEY === 'string' && env.CURSOR_API_KEY.trim()) return { apiKey: env.CURSOR_API_KEY.trim(), source: 'env' };
      if (env.FLOW_CLI_DETECT !== '0') {
        const cli = binaryExistsOnPath('cursor-agent', env);
        if (cli) return { cliPath: cli, source: 'cli' };
      }
      return null;
    }
    if (id === 'thinkingmachines') {
      if (saved) return { apiKey: saved, source: 'saved-key' };
      if (typeof env.TINKER_API_KEY === 'string' && env.TINKER_API_KEY.trim()) return { apiKey: env.TINKER_API_KEY.trim(), source: 'env' };
      const local = readTinkerConfigKey(env);
      if (local) return { apiKey: local, source: 'local-config' };
      return null;
    }
    return null;
  }

  function statusFor(id) {
    const def = PROVIDER_DEFS[id];
    if (!def) return null;
    const cred = resolveCredential(id);
    let account = '';
    let source = '';
    if (cred) {
      source = cred.source;
      if (cred.source === 'saved-key') account = def.name + ' · saved API key';
      else if (cred.source === 'env') account = def.name + ' · environment key';
      else if (cred.source === 'local-auth') account = def.name + ' · OpenCode CLI auth';
      else if (cred.source === 'local-config') account = def.name + ' · Tinker config key';
      else if (cred.source === 'cli') account = (id === 'cursor' ? 'Cursor CLI' : 'Claude CLI') + ' · local subscription';
    }
    return {
      id: def.id, name: def.name, tagline: def.tagline, kind: def.kind,
      connected: Boolean(cred), account, source, models: def.models.slice(),
      envManaged: Boolean(cred && cred.source === 'env')
    };
  }

  function listProviders() {
    return PROVIDER_ORDER.map(statusFor).filter(Boolean);
  }

  function connectProvider(id, body = {}) {
    if (!PROVIDER_DEFS[id]) throw new ProviderError('unknown_provider', 'That provider does not exist.', 404);
    const cfg = loadConfig();
    const entry = Object.assign({}, cfg.providers[id] || {});
    delete entry.disabled;
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (apiKey) entry.apiKey = apiKey;
    cfg.providers[id] = entry;
    saveConfig(cfg);
    const status = statusFor(id);
    if (status && status.connected) return status;
    // No credential found: restore prior config and explain what is needed.
    const hint = id === 'openai' ? 'Paste an OpenAI API key to connect.'
      : id === 'cursor' ? 'Install Cursor CLI (cursor-agent) or paste a Cursor API key.'
      : id === 'anthropic' ? 'Install Claude CLI (claude) or paste an Anthropic API key.'
      : id === 'thinkingmachines' ? 'Set TINKER_API_KEY or paste a Tinker API key.'
      : 'Set OPENCODE_GO_API_KEY or paste an OpenCode Go key.';
    throw new ProviderError('needs_key', hint, 422);
  }

  function disconnectProvider(id) {
    if (!PROVIDER_DEFS[id]) throw new ProviderError('unknown_provider', 'That provider does not exist.', 404);
    const cfg = loadConfig();
    const entry = Object.assign({}, cfg.providers[id] || {});
    delete entry.apiKey;
    entry.disabled = true;
    cfg.providers[id] = entry;
    saveConfig(cfg);
    return statusFor(id);
  }

  function chooseAutoModel(providerId, role) {
    const def = PROVIDER_DEFS[providerId];
    if (!def) return null;
    const preferred = (AUTO_ROLE_MODELS[providerId] && AUTO_ROLE_MODELS[providerId][role]) || def.models[0];
    return def.models.includes(preferred) ? preferred : def.models[0];
  }

  function resolveSeat(council, role) {
    const safeCouncil = council && typeof council === 'object' ? council : {};
    const mode = safeCouncil.mode === 'manual' ? 'manual' : 'auto';
    const models = safeCouncil.models && typeof safeCouncil.models === 'object' ? safeCouncil.models : {};
    const providerIds = PROVIDER_ORDER.filter(id => statusFor(id) && statusFor(id).connected);
    if (!providerIds.length) {
      throw new ProviderError('no_provider', 'No model provider is connected. Open Settings and connect a provider.', 503);
    }
    if (mode === 'manual') {
      const selection = models[role];
      if (typeof selection === 'string' && selection && selection !== 'auto') {
        const cut = selection.indexOf('/');
        const providerId = cut > 0 ? selection.slice(0, cut) : '';
        const model = cut > 0 ? selection.slice(cut + 1) : '';
        const def = PROVIDER_DEFS[providerId];
        if (def && providerIds.includes(providerId) && def.models.includes(model)) {
          return { role, provider: providerId, model, mode: 'manual', reason: 'Manual seat pick (' + role + ')' };
        }
      }
    }
    for (const providerId of providerIds) {
      const model = chooseAutoModel(providerId, role);
      if (model) {
        return {
          role, provider: providerId, model, mode,
          reason: mode === 'auto' ? 'FX auto · role default for ' + role : 'Auto fallback for ' + role
        };
      }
    }
    throw new ProviderError('no_provider', 'No connected provider has a usable model.', 503);
  }

  function providerFetchHeaders(providerId, cred) {
    if (providerId === 'opencode-go') {
      return {
        'Authorization': 'Bearer ' + cred.apiKey,
        'Content-Type': 'application/json',
        'User-Agent': 'opencode/1.19.6',
        'x-opencode-client': 'opencode',
        'x-opencode-session': sessions.get(providerId) || (() => { const s = 'ses_' + randomUUID(); sessions.set(providerId, s); return s; })()
      };
    }
    return { 'Authorization': 'Bearer ' + cred.apiKey, 'Content-Type': 'application/json', 'User-Agent': 'first-principles-flow/1.0' };
  }

  async function generateOpenCodeGo({ model, instructions, prompt, timeoutMs }) {
    const cred = resolveCredential('opencode-go');
    if (!cred || !cred.apiKey) throw new ProviderError('provider_not_connected', 'OpenCode Go is not connected.', 503);
    const baseUrl = (typeof env.OPENCODE_GO_BASE_URL === 'string' && env.OPENCODE_GO_BASE_URL.trim()) || 'https://opencode.ai/zen/go/v1';
    const url = baseUrl.replace(/\/+$/, '') + '/chat/completions';
    const res = await fetch(url, {
      method: 'POST',
      headers: providerFetchHeaders('opencode-go', cred),
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: instructions },
          { role: 'user', content: prompt }
        ],
        max_tokens: Number(env.FLOW_MAX_TOKENS) || 7000,
        stream: false
      }),
      signal: AbortSignal.timeout(timeoutMs || 120000)
    });
    const raw = await res.text();
    if (!res.ok) throw new ProviderError('provider_http_' + res.status, 'OpenCode Go returned HTTP ' + res.status + ': ' + raw.slice(0, 300), 502);
    let data;
    try { data = JSON.parse(raw); } catch { throw new ProviderError('provider_bad_json', 'OpenCode Go returned invalid JSON.', 502); }
    const msg = data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message : {};
    const content = Array.isArray(msg.content) ? msg.content.map(p => typeof p === 'string' ? p : (p && p.text) || '').join('') : (msg.content || '');
    const usage = data.usage ? { promptTokens: data.usage.prompt_tokens, completionTokens: data.usage.completion_tokens } : {};
    return { text: content, usage, rawModel: data.model || model };
  }

  async function generateOpenAI({ model, instructions, prompt, timeoutMs }) {
    const cred = resolveCredential('openai');
    if (!cred || !cred.apiKey) throw new ProviderError('provider_not_connected', 'OpenAI is not connected.', 503);
    const baseUrl = (typeof env.OPENAI_BASE_URL === 'string' && env.OPENAI_BASE_URL.trim()) || 'https://api.openai.com/v1';
    const url = baseUrl.replace(/\/+$/, '') + '/chat/completions';
    const res = await fetch(url, {
      method: 'POST',
      headers: providerFetchHeaders('openai', cred),
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: instructions }, { role: 'user', content: prompt }],
        max_tokens: Number(env.FLOW_MAX_TOKENS) || 7000,
        stream: false
      }),
      signal: AbortSignal.timeout(timeoutMs || 120000)
    });
    const raw = await res.text();
    if (!res.ok) throw new ProviderError('provider_http_' + res.status, 'OpenAI returned HTTP ' + res.status + ': ' + raw.slice(0, 300), 502);
    let data;
    try { data = JSON.parse(raw); } catch { throw new ProviderError('provider_bad_json', 'OpenAI returned invalid JSON.', 502); }
    const msg = data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message : {};
    const content = Array.isArray(msg.content) ? msg.content.map(p => typeof p === 'string' ? p : (p && p.text) || '').join('') : (msg.content || '');
    const usage = data.usage ? { promptTokens: data.usage.prompt_tokens, completionTokens: data.usage.completion_tokens } : {};
    return { text: content, usage, rawModel: data.model || model };
  }

  async function generateAnthropic({ model, instructions, prompt, timeoutMs }) {
    const cred = resolveCredential('anthropic');
    if (!cred) throw new ProviderError('provider_not_connected', 'Claude is not connected.', 503);
    if (cred.apiKey) {
      const url = ((typeof env.ANTHROPIC_BASE_URL === 'string' && env.ANTHROPIC_BASE_URL.trim()) || 'https://api.anthropic.com').replace(/\/+$/, '') + '/v1/messages';
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'x-api-key': cred.apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
          'User-Agent': 'first-principles-flow/1.0'
        },
        body: JSON.stringify({
          model,
          max_tokens: Number(env.FLOW_MAX_TOKENS) || 7000,
          system: instructions,
          messages: [{ role: 'user', content: prompt }]
        }),
        signal: AbortSignal.timeout(timeoutMs || 120000)
      });
      const raw = await res.text();
      if (!res.ok) throw new ProviderError('provider_http_' + res.status, 'Claude API returned HTTP ' + res.status + ': ' + raw.slice(0, 300), 502);
      let data;
      try { data = JSON.parse(raw); } catch { throw new ProviderError('provider_bad_json', 'Claude API returned invalid JSON.', 502); }
      const text = Array.isArray(data.content) ? data.content.map(block => block && block.type === 'text' ? block.text : '').join('') : '';
      const usage = data.usage ? { promptTokens: data.usage.input_tokens, completionTokens: data.usage.output_tokens } : {};
      return { text, usage, rawModel: data.model || model };
    }
    // Use the local Claude Code CLI (uses the user's Claude subscription login).
    const args = ['-p', '--output-format', 'text', '--model', model, '--append-system-prompt', instructions, prompt];
    const out = await runCli(cred.cliPath, args, { timeoutMs: timeoutMs || 120000, cwd: os.tmpdir(), env });
    return { text: stripAnsi(out), usage: {}, cli: 'claude' };
  }

  async function generateCursor({ model, instructions, prompt, timeoutMs }) {
    const cred = resolveCredential('cursor');
    if (!cred) throw new ProviderError('provider_not_connected', 'Cursor is not connected.', 503);
    if (cred.apiKey) {
      // cursor-agent accepts CURSOR_API_KEY; keep the key server-side.
      const cli = cred.cliPath || binaryExistsOnPath('cursor-agent', env);
      if (cli) {
        const args = ['-p', '--output-format', 'text', '--mode', 'ask'];
        if (model && model !== 'auto') args.push('--model', model);
        args.push(instructions + '\n\n' + prompt);
        const envWithKey = Object.assign({}, env, { CURSOR_API_KEY: cred.apiKey });
        const out = await runCli(cli, args, { timeoutMs: timeoutMs || 120000, cwd: os.tmpdir(), env: envWithKey });
        return { text: stripAnsi(out), usage: {}, cli: 'cursor-agent' };
      }
      throw new ProviderError('provider_not_supported', 'Cursor API keys need the Cursor CLI available on this machine.', 503);
    }
    const args = ['-p', '--output-format', 'text', '--mode', 'ask'];
    if (model && model !== 'auto') args.push('--model', model);
    args.push(instructions + '\n\n' + prompt);
    const out = await runCli(cred.cliPath, args, { timeoutMs: timeoutMs || 120000, cwd: os.tmpdir(), env });
    return { text: stripAnsi(out), usage: {}, cli: 'cursor-agent' };
  }

  async function generateThinkingMachines({ model, instructions, prompt, timeoutMs }) {
    const cred = resolveCredential('thinkingmachines');
    if (!cred || !cred.apiKey) throw new ProviderError('provider_not_connected', 'Thinking Machines is not connected.', 503);
    const FREE_LABEL = 'Inkling 2 Mini (free)';
    const PAID_LABEL = 'Inkling 2 Mini';
    const requestedApi = THINKING_MODEL_MAP[model] || (String(model || '').startsWith('thinkingmachines/') ? model : 'thinkingmachines/' + model);
    const isFree = requestedApi === THINKING_MODEL_MAP[FREE_LABEL];
    const baseUrl = (typeof env.TINKER_BASE_URL === 'string' && env.TINKER_BASE_URL.trim()) || 'https://tinker.thinkingmachines.dev/services/tinker-prod/oai/api/v1';
    const endpoint = baseUrl.replace(/\/+$/, '') + '/chat/completions';
    const bodyFor = (apiModel) => JSON.stringify({
      model: apiModel,
      messages: [
        { role: 'system', content: instructions },
        { role: 'user', content: prompt }
      ],
      max_tokens: Number(env.FLOW_TINKER_MAX_TOKENS) || Number(env.FLOW_MAX_TOKENS) || 7000,
      reasoning_effort: (env.FLOW_TINKER_EFFORT || 'medium')
    });
    async function attempt(apiModel) {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + cred.apiKey,
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'User-Agent': 'first-principles-flow/1.0'
        },
        body: bodyFor(apiModel),
        signal: AbortSignal.timeout(timeoutMs || 120000)
      });
      const raw = await res.text();
      return { res, raw };
    }
    function shouldFallback(status, raw) {
      if (status === 413 || status === 429 || status === 503) return true;
      return (status === 400 || status === 422) && /context|token|length|too long|maximum|limit|rate|quota|throttl|capacity|busy/i.test(raw);
    }
    let selectedApi = requestedApi;
    let fallback = false;
    let firstFailureStatus = null;
    let result = await attempt(selectedApi);
    if (!result.res.ok && isFree && env.FLOW_TINKER_FREE_FALLBACK !== '0' && shouldFallback(result.res.status, result.raw)) {
      firstFailureStatus = result.res.status;
      selectedApi = THINKING_MODEL_MAP[PAID_LABEL];
      fallback = true;
      result = await attempt(selectedApi);
    }
    const { res, raw } = result;
    if (!res.ok) {
      if (fallback) {
        const error = new ProviderError(
          'provider_fallback_failed',
          'Free Inkling 2 Mini failed (HTTP ' + firstFailureStatus + '); paid Inkling 2 Mini fallback failed (HTTP ' + res.status + ').',
          502
        );
        error.fallbackAttempted = true;
        error.initialStatus = firstFailureStatus;
        error.finalStatus = res.status;
        throw error;
      }
      throw new ProviderError('provider_http_' + res.status, 'Thinking Machines returned HTTP ' + res.status + '.', 502);
    }
    let data;
    try { data = JSON.parse(raw); } catch { throw new ProviderError('provider_bad_json', 'Thinking Machines returned invalid JSON.', 502); }
    const msg = data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message : {};
    let content = msg.content;
    if (Array.isArray(content)) content = content.map(part => typeof part === 'string' ? part : (part && part.text) || '').join('');
    if ((!content || !String(content).trim()) && msg.reasoning_content) {
      throw new ProviderError('provider_empty_content', 'Thinking Machines returned reasoning without a final answer. Try a higher max_tokens or another model.', 502);
    }
    const usage = data.usage ? { promptTokens: data.usage.prompt_tokens, completionTokens: data.usage.completion_tokens } : {};
    const labelFor = (apiModel) => Object.keys(THINKING_MODEL_MAP).find(k => THINKING_MODEL_MAP[k] === apiModel) || apiModel;
    const modelLabel = fallback ? PAID_LABEL : labelFor(selectedApi);
    return {
      text: content || '', usage, rawModel: data.model || selectedApi, modelLabel,
      fallback, fallbackFrom: fallback ? FREE_LABEL : null
    };
  }

  function runCli(command, args, { timeoutMs = 120000, cwd, env: childEnv } = {}) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(command, args, { cwd, env: childEnv || env, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (err) {
        reject(new ProviderError('cli_spawn_failed', 'Could not start ' + path.basename(command) + ': ' + err.message, 502));
        return;
      }
      let stdout = '';
      let stderr = '';
      let done = false;
      const maxBytes = 4 * 1024 * 1024;
      const finish = (fn, value) => { if (done) return; done = true; fn(value); };
      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 1500);
        finish(reject, new ProviderError('cli_timeout', path.basename(command) + ' did not finish in time.', 504));
      }, timeoutMs);
      child.stdout.on('data', chunk => {
        if (stdout.length < maxBytes) stdout += chunk.toString();
      });
      child.stderr.on('data', chunk => {
        if (stderr.length < 8000) stderr += chunk.toString();
      });
      child.on('error', err => {
        clearTimeout(timer);
        finish(reject, new ProviderError('cli_failed', 'Could not run ' + path.basename(command) + ': ' + err.message, 502));
      });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) {
          const detail = stripAnsi(stderr || stdout).trim().slice(0, 400);
          finish(reject, new ProviderError('cli_failed', path.basename(command) + ' exited with code ' + code + (detail ? ': ' + detail : ''), 502));
          return;
        }
        finish(resolve, stdout);
      });
    });
  }

  async function generate({ providerId, model, instructions, prompt, timeoutMs }) {
    switch (providerId) {
      case 'opencode-go': return generateOpenCodeGo({ model, instructions, prompt, timeoutMs });
      case 'openai': return generateOpenAI({ model, instructions, prompt, timeoutMs });
      case 'anthropic': return generateAnthropic({ model, instructions, prompt, timeoutMs });
      case 'cursor': return generateCursor({ model, instructions, prompt, timeoutMs });
      case 'thinkingmachines': return generateThinkingMachines({ model, instructions, prompt, timeoutMs });
      default: throw new ProviderError('unknown_provider', 'Unknown provider: ' + providerId, 400);
    }
  }

  return {
    listProviders, statusFor, connectProvider, disconnectProvider,
    resolveSeat, generate, resolveCredential
  };
}
