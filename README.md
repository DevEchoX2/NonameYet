# Console-OS Virtual Browser

Serverless virtual browser platform with a monochrome HTML5 Canvas UI on GitHub Pages and a Cloudflare Worker backend using `@cloudflare/puppeteer`.

## Directory structure

```
frontend/
  index.html
  styles.css
  app.js
worker/
  src/
    index.js
  package.json
  package-lock.json
  wrangler.toml
```

## Frontend (GitHub Pages)

Serve the `frontend/` directory from GitHub Pages. The client connects to the Worker using the `worker` query parameter, for example:

```
https://example.github.io/console-os/?worker=https://virtual-browser-worker.example.workers.dev
```

## Backend (Cloudflare Worker)

The Worker exposes a `POST /stream` endpoint that returns a compressed JPEG frame, and supports queued click/typing actions.

### Wrangler commands

```bash
cd worker
npm install
wrangler login
wrangler dev
wrangler deploy
```
