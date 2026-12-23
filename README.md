# FlowX

I built FlowX to check whether an API still works, even when it takes several requests to find out.<br>
When a check slows down, I can see how much time went to DNS, connection setup, TLS, the first byte and the download.

[![CI](https://github.com/cyberman-1/flowx/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/cyberman-1/flowx/actions/workflows/ci.yml) · **[Live app](https://flowx-monitor-joel.fly.dev)**

![FlowX overview with monitor health, uptime and recent runs](docs/screenshots/overview.png)

## What it does

- Run a single HTTP check or chain requests. Pass values between steps and check the responses.
- Compare runs, spot slowdowns and track TLS certificate expiry.
- Open incidents after repeated failures, send alerts and pause notifications during maintenance.
- Choose which monitors appear on a public status page with 30 days of history.

![Monitor detail with latency percentiles, failed checks and request timings](docs/screenshots/monitor-detail.png)

## Why I picked this stack

| Choice | Why it fits |
| --- | --- |
| Node + Express vs Python or Go | I can time socket events directly and use JavaScript on both sides. |
| SQLite WAL vs Postgres + Redis | One file holds the schedule, history and alert queue. Readers can keep working during writes. |
| React + Vite vs Next.js | Express already handles routing and sessions. I only need a static browser build. |
| Cookies + Node crypto vs JWT or Auth0 | I can revoke sessions in SQLite and hash passwords with scrypt. |
| `ipaddr.js` vs regex | I need to check IPv4 and IPv6 ranges, including IPv4 addresses mapped into IPv6. |
| Vitest vs Jest | I can test ES modules and import TypeScript helpers without a separate transform setup. |

## How it works inside

1. The scheduler claims due checks with an atomic SQLite update. It renews each lease during the run. Another worker can reclaim an expired lease after a crash.
2. To guard against SSRF, FlowX checks every DNS answer for private or special addresses, pins the connection to a checked address and repeats the checks on redirects.
3. Run details hide extracted secrets. FlowX encrypts webhook signing secrets with AES-256-GCM.
4. A SQLite outbox retries alerts in order per channel, so a recovery waits for the incident notification.
5. After five successful baseline runs, FlowX compares the latest success with the median and p95. It flags significant slowdowns and points to the phase that grew most.

## Quick start

With Node 22, run these commands from the project root.

```sh
npm ci
npm --prefix frontend ci
npm run build:ui
npm test
npm start
```

Open [localhost:3000](http://localhost:3000) and register, or visit [the sample page](http://localhost:3000/sample). I build before testing because the frontend tests read `frontend/dist/`.

For Docker, generate a key once and keep the private `.env` file with your installation. The first command leaves an existing file alone.

```sh
test -e .env || (umask 077 && printf 'FLOWX_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" > .env)
docker build -t flowx .
docker run --rm -p 127.0.0.1:3000:3000 --env-file .env -v flowx_data:/data flowx
```

## Environment variables

`npm start` reads the process environment. To load a local file, run `node --env-file=.env server.js`. See [the example](.env.example).

| Variable | What to set |
| --- | --- |
| `FLOWX_ENCRYPTION_KEY` | A stable 32-byte key, such as 64 hex digits. Required in production. Back it up with the database. |
| `FLOWX_ALLOWED_ORIGINS` | Comma-separated browser origins. Behind a TLS proxy, include the exact public HTTPS origin without a trailing slash. |
| `FLOWX_DB_PATH` | Defaults to `./data/flowx.db`. Docker and Fly use `/data/flowx.db`. |
| `PORT` | HTTP port, default `3000`. |
| `NODE_ENV` | Use `production` for Secure cookies and a required encryption key. |

## Main pages & API

| Page | API |
| --- | --- |
| `/register`, `/signin` | `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me` |
| `/console` | `GET` or `POST /api/monitors`, plus `/api/incidents`, `/api/alert-channels` and `/api/maintenance-windows` |
| `/console/monitors/:id` | `POST /api/monitors/:id/run`, `GET /api/monitors/:id/logs` and `GET /api/monitors/:id/compare` |
| `/status/:slug` | `GET /api/public/status/:slug?history=30d` |

## Real test results

I ran `npm run build:ui && npm test` on Node 22.23.2. **84 of 84 tests passed across 7 files in 4.27 seconds**, with zero `duplexPair` warnings.

## Honest limits

- One machine owns the SQLite disk. Restarts briefly interrupt checks.
- Registration is open at `/register`. There’s no rate limiting yet.
- `monitors.config_json` is unencrypted at rest. Avoid putting sensitive credentials in monitor inputs.
- Each workflow allows up to 20 steps. Each monitored response body is limited to 2 MiB.

Yalla Nathan Joel — B.Tech CSE, 2028, Andhra University College of Engineering
