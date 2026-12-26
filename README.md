# First Principle Flow

**A First Principle Thinking decision workflow — from brief to result.**

Turn a rough brief into a real problem, a root-cause end goal, solutions, plans, and executable steps on one visual map, worked by a council of AI models.

![First Principle Flow workspace](screenshots/first-principle-flow.png)

## Quick start

Requires **Node.js 22.12+**.

```bash
git clone https://github.com/slidearts/first-principle-flow.git
cd first-principle-flow
npm install
npm start
```

Open **http://127.0.0.1:4173**

On the first visit, create the admin account. There is no default password. Later, use **Settings → Account** to change it.

The workspace starts empty. Use **New brief** or **Load demo**.

## Connect a model

A connected model is required for live generation, chat, and the council. Open **Settings → Providers** and click **Connect**:

| Provider | How it connects |
| --- | --- |
| **Claude** | Detects a signed-in Claude Code CLI (`claude`), or paste an Anthropic API key |
| **Cursor** | Detects a signed-in Cursor CLI (`cursor-agent`), or paste a Cursor API key |
| **OpenCode Go** | Detects a signed-in OpenCode CLI, or paste an OpenCode Go key |
| **OpenAI** | Paste an OpenAI API key |
| **Thinking Machines** | Detects a local Tinker config, or paste a Tinker API key |

Local harnesses are detected automatically and connect without a key. Any key you paste stays on your machine in `.flow-data/connections.json` (mode 600) and is never sent to the browser.

## What it includes

- A single-page flow map: Brief → Problems → End goal → Solutions → Plans → Steps → Result
- A model picker on each stage and a configurable model council
- First-run admin auth with password change in Settings
- Local SQLite memory and reusable playbooks
- An MCP endpoint so any MCP-capable agent can drive the same workspace

## Tech stack

- **Node.js 22** — server and API modules, no build step
- **JavaScript, HTML, CSS** — single-page workspace with no frontend framework
- **SQLite** — local memory for briefs, evidence, and playbooks
- **Docker** — optional container packaging for deployment

## Run with Docker (optional)

The app runs directly with `npm start`; Docker is not required. To run the same server in a container:

```bash
cp .env.example .env
docker compose up --build
```

Open **http://127.0.0.1:4173**.

## License

MIT © SlideArts — see [LICENSE](LICENSE).
