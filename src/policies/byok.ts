import { pool } from '../db';
import { errorResponse } from '../errors';
import type { Ctx, Policy, ResponseInfo, Usage } from '../types';

type Provider = 'openai' | 'anthropic' | 'google';
type Upstream = 'neon' | Provider;
type Next = (opts?: { signal?: AbortSignal }) => Promise<Response>;

// Neon model ID -> provider and the provider's model ID. OpenAI and Google
// write versions with dots, so check each provider's model list when you add one.
const MODELS: Record<string, [Provider, string]> = {
  'gpt-5-4-mini': ['openai', 'gpt-5.4-mini'],
  'gpt-5-5': ['openai', 'gpt-5.5'],
  'claude-haiku-5-5': ['anthropic', 'claude-haiku-5-5'],
  'claude-sonnet-5-5': ['anthropic', 'claude-sonnet-5-5'],
  'gemini-3-8-flash': ['google', 'gemini-3.8-flash'],
};

const HOSTS: Record<Provider, string> = {
  openai: process.env.BYOK_OPENAI_URL ?? 'https://api.openai.com',
  anthropic: process.env.BYOK_ANTHROPIC_URL ?? 'https://api.anthropic.com',
  google: process.env.BYOK_GOOGLE_URL ?? 'https://generativelanguage.googleapis.com',
};

const KEY_NAMES: Record<Provider, string> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  google: 'GEMINI_API_KEY',
};

const TIMEOUT_MS = Number(process.env.BYOK_TIMEOUT_MS ?? 15000);
const FAULTS = process.env.BYOK_FAULTS === 'allow';

interface Target {
  provider: Provider;
  model: string;
  path: string;
}
interface Route {
  mode: 'neon' | 'provider';
  fallback: boolean;
  keySet: string | null;
}
interface Leg {
  upstream: Upstream;
  keySource: 'neon' | 'secret' | 'request';
  key?: string;
  target?: Target;
}
type Outcome = { res: Response } | { fail: string; res?: Response };

// The provider API path for this request, or null when the provider leg doesn't apply.
function target(ctx: Ctx): Target | null {
  const entry = ctx.req.model ? MODELS[ctx.req.model] : undefined;
  if (!entry) return null;
  const [provider, model] = entry;
  const { dialect, search } = ctx.req;
  let path: string | null = null;
  if (dialect === 'chat' && provider === 'openai') path = '/v1/chat/completions';
  if (dialect === 'chat' && provider === 'google') path = '/v1beta/openai/chat/completions';
  if (dialect === 'responses' && provider === 'openai') path = '/v1/responses';
  if (dialect === 'anthropic' && provider === 'anthropic') path = '/v1/messages';
  if (dialect === 'gemini' && provider === 'google') {
    path = `/v1beta/models/${model}:${ctx.req.path.slice(ctx.req.path.lastIndexOf(':') + 1)}`;
  }
  return path ? { provider, model, path: path + search } : null;
}

function anthropicVersion(ctx: Ctx): string {
  return ctx.req.headers.get('anthropic-version') ?? '2026-10-21';
}

// Anthropic API versions from 2026-10-21 on reject temperature, top_p, and top_k with a 400.
function anthropicBody(ctx: Ctx): unknown {
  const body = ctx.req.body;
  if (!body || anthropicVersion(ctx) < '2026-10-21') return body;
  const { temperature, top_p, top_k, ...rest } = body;
  return rest;
}

// The gateway accepts max_tokens on Chat Completions, but OpenAI's reasoning models reject it.
function openaiBody(ctx: Ctx): unknown {
  const body = ctx.req.body;
  if (!body || ctx.req.dialect !== 'chat' || !('max_tokens' in body)) return body;
  const { max_tokens, ...rest } = body;
  return { max_completion_tokens: max_tokens ?? undefined, ...rest };
}

function authHeaders(ctx: Ctx, provider: Provider, key: string): Record<string, string> {
  if (provider === 'google' && ctx.req.dialect === 'gemini') return { 'x-goog-api-key': key };
  if (provider === 'anthropic') {
    return { authorization: `Bearer ${key}`, 'anthropic-version': anthropicVersion(ctx) };
  }
  return { authorization: `Bearer ${key}` };
}

// The most specific row wins: the proxy key, then the caller's team, then '*'.
const routes = new Map<string, { at: number; route: Route }>();
async function routeFor(ctx: Ctx): Promise<Route> {
  const scopes = [
    `key:${ctx.caller.keyId}`,
    ...(ctx.caller.team ? [`team:${ctx.caller.team}`] : []),
    '*',
  ];
  const cacheKey = scopes.join('|');
  const hit = routes.get(cacheKey);
  if (hit && Date.now() - hit.at < 30_000) return hit.route;
  const { rows } = await pool.query(
    `select mode, fallback, key_set from byok_routes
     where scope = any($1) order by array_position($1, scope) limit 1`,
    [scopes]
  );
  const route: Route = rows[0]
    ? { mode: rows[0].mode, fallback: rows[0].fallback, keySet: rows[0].key_set }
    : { mode: 'neon', fallback: true, keySet: null };
  routes.set(cacheKey, { at: Date.now(), route });
  return route;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
  let timer: ReturnType<typeof setTimeout>;
  const t = new Promise<'timeout'>((resolve) => (timer = setTimeout(() => resolve('timeout'), ms)));
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

// Decide from the status (and a 429's error code) whether to try the other upstream.
async function check(leg: Leg, res: Response): Promise<Outcome> {
  if (res.ok) return { res };
  const text = await res.text();
  const copy = new Response(text, { status: res.status, headers: res.headers });
  const fail = { fail: `${leg.upstream} ${res.status}`, res: copy };
  if (leg.upstream === 'neon') {
    if (res.headers.get('x-should-retry') === 'false') return { res: copy };
    if (res.status >= 500) return fail;
    if (res.status === 429 && text.includes('REQUEST_LIMIT_EXCEEDED')) return fail;
    return { res: copy };
  }
  if (res.status >= 500 || [401, 403, 404, 429].includes(res.status)) return fail;
  return { res: copy };
}

// Read the first chunk of a stream before the caller sees anything, so a leg
// that sends 200 and then stalls or fails can still be replaced.
async function firstChunk(res: Response): Promise<Outcome> {
  const reader = res.body!.getReader();
  const first = await withTimeout(reader.read(), TIMEOUT_MS).catch(() => 'error' as const);
  if (first === 'timeout' || first === 'error' || first.done) {
    await reader.cancel().catch(() => {});
    return { fail: first === 'timeout' ? 'timeout' : 'stream error' };
  }
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(first.value);
    },
    async pull(c) {
      const { done, value } = await reader.read();
      if (done) c.close();
      else c.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return { res: new Response(body, { status: res.status, headers: res.headers }) };
}

// With BYOK_FAULTS=allow, the x-byok-fault header makes the Neon leg fail on purpose.
async function fault(name: string, next: Next, signal: AbortSignal): Promise<Response> {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (name === 'neon-503') {
    return json(503, {
      error_code: 'TEMPORARILY_UNAVAILABLE',
      message: 'ai gateway upstream model is temporarily over capacity. Retry later',
    });
  }
  if (name === 'neon-429') {
    return json(429, {
      error_code: 'REQUEST_LIMIT_EXCEEDED',
      message: "You've reached your AI Gateway daily spend limit.",
    });
  }
  if (name === 'neon-stall') {
    return new Response(new ReadableStream(), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }
  const res = await next({ signal });
  if (name !== 'neon-midstream' || !res.body) return res;
  // Pass the first chunk through, then break the stream a second later.
  const reader = res.body.getReader();
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      if (sent) {
        await new Promise((r) => setTimeout(r, 1000));
        return c.error(new Error('injected mid-stream failure'));
      }
      const { done, value } = await reader.read();
      sent = true;
      if (done) c.close();
      else c.enqueue(value);
    },
  });
  return new Response(body, { status: res.status, headers: res.headers });
}

async function attempt(ctx: Ctx, leg: Leg, next: Next): Promise<Outcome> {
  const abort = new AbortController();
  const { model, body } = ctx.req;
  if (leg.target) {
    ctx.state.upstream = {
      baseUrl: HOSTS[leg.target.provider],
      path: leg.target.path,
      headers: authHeaders(ctx, leg.target.provider, leg.key!),
    };
    ctx.req.model = leg.target.model;
    if (leg.target.provider === 'anthropic') ctx.req.body = anthropicBody(ctx);
    if (leg.target.provider === 'openai') ctx.req.body = openaiBody(ctx);
  }
  try {
    const injected = leg.upstream === 'neon' ? (ctx.state.byokFault as string | null) : null;
    const call = injected ? fault(injected, next, abort.signal) : next({ signal: abort.signal });
    const res = ctx.req.stream ? await withTimeout(call, TIMEOUT_MS) : await call;
    if (res === 'timeout') {
      abort.abort();
      return { fail: `${leg.upstream} timeout` };
    }
    const checked = await check(leg, res);
    if ('fail' in checked || !ctx.req.stream || !res.ok) return checked;
    const peeked = await firstChunk(checked.res);
    return 'fail' in peeked ? { fail: `${leg.upstream} ${peeked.fail}` } : peeked;
  } catch {
    return { fail: `${leg.upstream} network error` };
  } finally {
    delete ctx.state.upstream;
    ctx.req.model = model;
    ctx.req.body = body;
  }
}

function label(res: Response, leg: Leg, failover: string | null): Response {
  const headers = new Headers(res.headers);
  headers.set('x-proxy-upstream', leg.upstream);
  if (failover) headers.set('x-proxy-failover', failover);
  return new Response(res.body, { status: res.status, headers });
}

export const byok: Policy = {
  name: 'byok',

  async before(ctx) {
    // Read the per-request key and the fault switch, then drop both headers.
    const requestKey = ctx.req.headers.get('x-provider-key');
    ctx.state.byokFault = FAULTS ? ctx.req.headers.get('x-byok-fault') : null;
    ctx.req.headers.delete('x-provider-key');
    ctx.req.headers.delete('x-byok-fault');

    // Model lists always come from the gateway, so clients can discover models on any route.
    const neon: Leg = { upstream: 'neon', keySource: 'neon' };
    if (ctx.req.dialect === 'models') {
      ctx.state.byokLegs = [neon];
      return;
    }
    const t = target(ctx);
    const what = `${ctx.req.model ?? 'this request'} on ${ctx.req.path}`;
    if (requestKey && !t) {
      return errorResponse(ctx, 400, 'byok_unsupported', `x-provider-key doesn't apply to ${what}`);
    }
    const route = await routeFor(ctx);
    const secret = t
      ? process.env[KEY_NAMES[t.provider] + (route.keySet ? `_${route.keySet}` : '')]
      : undefined;
    const key = requestKey ?? secret;
    const provider: Leg | null =
      t && key
        ? { upstream: t.provider, keySource: requestKey ? 'request' : 'secret', key, target: t }
        : null;
    // A provider route without fallback keeps the caller off the gateway.
    if (!provider && route.mode === 'provider' && !route.fallback) {
      return errorResponse(
        ctx,
        400,
        'byok_provider_only',
        `This proxy key uses provider APIs only, and the proxy can't send ${what} to a provider`
      );
    }
    const legs =
      provider && (requestKey || route.mode === 'provider')
        ? [provider, neon]
        : provider
          ? [neon, provider]
          : [neon];
    ctx.state.byokLegs = route.fallback ? legs : legs.slice(0, 1);
  },

  async forward(ctx, next) {
    const legs = ctx.state.byokLegs as Leg[];
    const failures: string[] = [];
    let failed: { res: Response; leg: Leg } | null = null;
    const reply = (res: Response, leg: Leg) => {
      const failover = legs.length > 1 && failures.length ? failures.join(', ') : null;
      ctx.state.byok = {
        upstream: leg.upstream,
        keySource: leg.keySource,
        model: leg.target?.model ?? ctx.req.model,
        failover,
      };
      return label(res, leg, failover);
    };
    for (const leg of legs) {
      const out = await attempt(ctx, leg, next);
      if (!('fail' in out)) return reply(out.res, leg);
      // The caller disconnected, so stop here and record 499 in byok_usage.
      if (ctx.signal.aborted) return reply(new Response(null, { status: 499 }), leg);
      failures.push(out.fail);
      if (out.res && !failed) failed = { res: out.res, leg };
    }
    // Every leg failed: return the first error response, or a 504 if no leg answered.
    if (failed) return reply(failed.res, failed.leg);
    return reply(
      errorResponse(ctx, 504, 'byok_no_upstream', `No upstream answered: ${failures.join(', ')}`),
      legs[0]
    );
  },

  async after(ctx: Ctx, res: ResponseInfo, usage: Usage | null) {
    const b = ctx.state.byok as
      | { upstream: Upstream; keySource: string; model?: string; failover: string | null }
      | undefined;
    if (!b) return;
    await pool.query(
      `insert into byok_usage (request_id, key_id, team, dialect, model, upstream, upstream_model, key_source,
         failover, status, completed, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        ctx.requestId,
        ctx.caller.keyId,
        ctx.caller.team ?? null,
        ctx.req.dialect,
        ctx.req.model ?? null,
        b.upstream,
        b.model ?? null,
        b.keySource,
        b.failover,
        res.status,
        res.completed,
        usage?.inputTokens ?? 0,
        usage?.outputTokens ?? 0,
        usage?.cacheReadTokens ?? 0,
        usage?.cacheWriteTokens ?? 0,
      ]
    );
  },
};
