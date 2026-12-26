# Fall back to your own provider keys from Neon AI Gateway

![](https://neon.com/api/og?title=RmFsbCBiYWNrIHRvIHlvdXIgb3duIHByb3ZpZGVyIGtleXMgZnJvbSBOZW9uIEFJIEdhdGV3YXk=)

<p>
  An API-compatible proxy for Neon AI Gateway on Neon Functions, with a <code>byok</code> module that keeps OpenAI, Anthropic, and Google API keys as function secrets. When the gateway fails before the first byte, the proxy sends the request to your provider account, and Postgres holds the routing rules and a usage row for each request.
</p>

Guide &rarr; https://neon.com/guides/ai-gateway-proxy-byok-failover

## Get started

You need Node.js 24, the [Neon CLI](https://neon.com/docs/cli/install), and a Neon project with [AI Gateway prepaid credits](https://neon.com/docs/ai-gateway/prepaid-credits) in a region where Neon Functions and AI Gateway are available.

```bash
git clone https://github.com/rishi-raj-jain/neon-ai-gateway-proxy-byok-failover
cd neon-ai-gateway-proxy-byok-failover
npm install
cp .env.example .env.local
```

Add the provider keys you have to `.env.local`. Then link the directory to your Neon project, create the tables, and deploy:

```bash
neon link
neon psql -- -f schema.sql
neon psql -- -f byok.sql
neon deploy --env .env.local
```

Create a proxy key with `node --env-file=.env.local scripts/keys.ts create --name alice --user alice --team web`. The guide covers routes for teams and proxy keys, provider keys sent with each request, and the fault switch for testing failover on a preview branch.

## What's in the repository

- `src/`: the proxy from [Run an API-compatible proxy for Neon AI Gateway on Neon Functions](https://neon.com/guides/ai-gateway-proxy-neon-functions), with the `byok` module in `src/policies/byok.ts`, registered in `src/policies.ts`
- `schema.sql`: the `proxy_keys` and `model_prices` tables
- `byok.sql`: the `byok_routes` and `byok_usage` tables
- `neon.ts`: the function, with the provider keys declared as optional secrets and the `BYOK_FAULTS` test switch as a config variable
- `scripts/keys.ts`: create, list, and revoke proxy keys
- `examples/`: SDK clients that read `x-proxy-upstream` or send `x-provider-key`

## License

MIT
