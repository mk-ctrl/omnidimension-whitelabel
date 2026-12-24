# TringFlow voice workspace

## Development

Install dependencies with npm install. Run the API and frontend in separate terminals.

PowerShell mock API (no live voice provider):

    $env:OMNIDIMENSION_MOCK = 'true'
    npm run dev:api

Frontend:

    npm run dev:web

Open http://localhost:5173. Vite proxies /api to Fastify on port 3000. Create an account to exercise the mock provisioning flow.

Run npm run typecheck:web and npm run build:web to validate the frontend. Run npm test for the backend and API client test suite.

Production hosting should serve web/dist with a fallback to index.html for client routes and reverse-proxy /api/* to the existing Fastify API, stripping the /api prefix.
