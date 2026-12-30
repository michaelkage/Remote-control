# Remote Control 2.0

A private web command centre for an Android phone controlled through MacroDroid.

## Architecture

- **Frontend:** static HTML/CSS/JS in `frontend/`, published through GitHub Pages.
- **API:** Fastify in `api/`, hosted on Render.
- **Device bridge:** a MacroDroid Webhook URL stored only as a Render secret.

The browser never receives the MacroDroid webhook URL. It authenticates to the API with a bearer token. The API forwards only an allow-listed set of commands.

## Current command set

Wi-Fi on/off/toggle, mobile data on/off, Bluetooth on/off, hotspot on/off, torch on/off, maximum volume, DND off/silence, Home, Back, Recent Apps, Quick Settings, screen on/off, stop sound.

## Render environment variables

Set these in the Render service environment:

- `CONTROL_TOKEN`: long random secret used by the dashboard.
- `MACRODROID_WEBHOOK_URL`: full private MacroDroid webhook URL, including its unique path.
- `ALLOWED_ORIGIN`: exact GitHub Pages origin, e.g. `https://michaelkage.github.io`.

Never commit these values. The API intentionally fails closed if either secret is missing.

## Deploy API on Render

- Root directory: `api`
- Build command: `npm install`
- Start command: `npm start`
- Health check: `/healthz`
- Region: Frankfurt
- Plan: Free

## Publish frontend on GitHub Pages

Enable Pages with GitHub Actions and publish the `frontend/` directory. Set `frontend/config.js` API_BASE_URL to the deployed Render service origin. Set Render `ALLOWED_ORIGIN` to the GitHub Pages site origin.

## Security and limitations

The API token is a bearer secret; do not share it. The frontend stores it in sessionStorage only. The initial implementation does not persist activity logs and does not receive device-side execution acknowledgements. A webhook HTTP success only means MacroDroid accepted the request. Some Android actions require permissions, root, ADB/Shizuku, or a MacroDroid helper depending on Android version.
