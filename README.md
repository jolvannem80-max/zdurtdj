# ForroRandi AI Backend (stable)

Build: 20260127-backend-v2

## Run locally
```bash
npm install
npm start
```

## Render health
- `GET /` -> `OK`
- `GET /health` -> JSON with `build`
- `GET /version` -> JSON with `build`

## Important ENV
### Core
- `OPENAI_API_KEY` (recommended)
- `OPENAI_MODEL` (optional, default: `gpt-4.1-mini`)
- `CORS_ORIGINS` (optional, default: `*`)
- `PUBLIC_BASE_URL` (recommended on Render, e.g. `https://your-service.onrender.com`)


### Persistence (Render)
- `DB_PATH` (optional): JSON DB file path. If Render persistent disk is mounted at `/var/data`, the backend will automatically use `/var/data/db.json`.
- Recommended: attach a Render persistent disk at `/var/data` to keep audit + internal chat + training after redeploy.

### Credits
- `MESSAGE_COST` (optional, default: `10`)

### SumUp (kártyás fizetés)
- `SUMUP_API_KEY` (Bearer token)
- `SUMUP_MERCHANT_CODE`
- `PUBLIC_BASE_URL` (szükséges a webhookhoz)

Endpointok:
- `POST /v1/sumup/create-hosted-checkout`
- `POST /v1/sumup/webhook`

### Profile images
Backend does NOT host the `/profiles` folder.
If you see backend logs like `GET /profiles/... 404`, it means the frontend is pointing assets to the backend.
You can set:
- `ASSET_ORIGIN=https://forrorandi.hu`
so backend will redirect `/profiles/...` to the frontend.
