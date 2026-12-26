create table if not exists byok_routes (
  scope text primary key,  -- 'key:<proxy key ID>', 'team:<team>', or '*'
  mode text not null default 'neon' check (mode in ('neon', 'provider')),
  fallback boolean not null default true,
  key_set text             -- suffix of the secret names, for example RESEARCH for ANTHROPIC_API_KEY_RESEARCH
);

create table if not exists byok_usage (
  id bigserial primary key,
  request_id text not null,
  key_id text not null,
  team text,
  dialect text not null,
  model text,
  upstream text not null,
  upstream_model text,
  key_source text not null,
  failover text,
  status int not null,
  completed boolean not null,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cache_read_tokens int not null default 0,
  cache_write_tokens int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists byok_usage_created_at on byok_usage (created_at);
