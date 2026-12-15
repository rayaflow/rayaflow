# Deploy Rayaflow on Cloudflare Workers

The Worker build serves the whole thing from one address: dashboard at `/`,
the SDK at `/sdk.js`, and the API at `/api/*`. Free plan, no card.

## One time

```bash
npm install -g wrangler
wrangler login                                  # or export CLOUDFLARE_API_TOKEN=...
wrangler kv namespace create FLAGS              # copy the id
# paste that id into wrangler.toml, then:
wrangler secret put ADMIN_TOKEN                 # choose a long random string
```

## Deploy

```bash
wrangler deploy
```

It prints the address, something like `https://raya.<your-subdomain>.workers.dev`.
Open it, paste the admin token, add a flag.

## Use it

```html
<script src="https://raya.<your-subdomain>.workers.dev/sdk.js" data-user="USER_ID"></script>
```

```js
Rayaflow.isOn('new-checkout')
```

## What is different from the Node server

- Flags live in Workers KV under one key, `config`, instead of `flags.json`.
  Read a copy any time with `wrangler kv key get --namespace-id <id> config`.
- Writes are read, change, write on that one key. Two admins changing two
  different flags at the same instant can lose one change. Fine for one or
  two people; not for a team editing at the same time.
- The API answers from the edge, so `GET /api/flags` is cached 15 seconds
  and carries an ETag.
- Free plan limits: 100,000 reads and 1,000 writes a day. Reads are what the
  SDK spends; 1,000 writes a day is a lot of flag flipping.

## Check the build before deploying

```bash
node worker/test-worker.mjs
```

Runs the Worker in Node with a stubbed KV: 13 checks, including 200 users
evaluated against the same engine the Node server uses.
