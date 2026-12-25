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

## Local 24-hour reseller trial

1. Before using the key, run `npm run typecheck`, `npm run typecheck:web`, `npm run build:web` and `npm test`. Run the API in mock mode and open the workspace at `http://localhost:5173`. Exercise signup, team invitations by manual token, provisioning, agent setup, inventory search and campaign controls.
2. Stop the mock API. Use a separate database for the live run, or leave `DATABASE_URL` empty for a disposable in-memory session. Existing mock organizations contain simulated provider IDs. Keep the live API running throughout a session if using in-memory storage.
3. Put the trial key in the ignored root `.env` as `OMNIDIMENSION_API_KEY`, set `OMNIDIMENSION_MOCK=false`, and remove any overriding `OMNIDIMENSION_MOCK` value in the API terminal. Restart the API. Start with a fresh signup and supply the required owner phone for live provisioning.
4. Verify child provisioning, agent creation and reads first. Check carrier eligibility, credits and line capacity before testing a number purchase or a controlled call to an authorized destination. Verify call history and transcripts after the call finishes.
5. Keep payment sandbox checks separate from live voice fulfillment. Hosted checkout needs separate gateway keys and approved unit prices. Carrier redirect verification may require a provider-approved HTTPS return URL even with the rest of the app running locally.

Production hosting should serve web/dist with a fallback to index.html for client routes and reverse-proxy /api/* to the existing Fastify API, stripping the /api prefix.
