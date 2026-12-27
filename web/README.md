# Tringflow frontend

## Development

Follow the [root setup](../README.md#run-locally-in-mock-mode) to install locked dependencies and copy `.env.example` to the root `.env`. Run the API and frontend in separate terminals from the repository root.

PowerShell mock API (no live voice provider):

    npm.cmd run dev:api

Frontend:

    npm.cmd run dev:web

Open [http://localhost:5173](http://localhost:5173). Vite proxies `/api` to Fastify on port `3000`. On macOS and Linux, use `npm` in place of `npm.cmd`.

## Mock demo walkthrough

1. Sign up and wait for your organization to become active. The provisioning worker creates a simulated OmniDimension child account in the background.
2. Open **Agents** and create a voice agent. Open **Numbers** to browse the mock US inventory and optionally assign a simulated number to the agent.
3. To enable a simulated test call, add one mock line using the API from a third PowerShell terminal. Use the email and password from your demo signup. The request records a simulated allocation without opening hosted checkout.

   ```powershell
   $session = Invoke-RestMethod http://localhost:3000/auth/login -Method Post -ContentType 'application/json' -Body (@{
     email = 'your-demo-email@example.test'
     password = 'your-demo-password'
   } | ConvertTo-Json)
   Invoke-RestMethod http://localhost:3000/billing/lines -Method Post -ContentType 'application/json' -Headers @{
     Authorization = "Bearer $($session.accessToken)"
     'Idempotency-Key' = [guid]::NewGuid().ToString()
   } -Body (@{ orgId = $session.orgId; lines = 1; amount = 1 } | ConvertTo-Json)
   ```

4. Refresh the workspace, open the agent, and use **Test call** with a demo number such as `+15550100199`. Open **Call history** to view the simulated transcript. No real call is placed in mock mode.

Run `npm run typecheck:web` and `npm run build:web` to validate the frontend. Run `npm test` for the backend and API client test suite.

## Local 24-hour reseller trial

1. Before using the key, run `npm run typecheck`, `npm run typecheck:web`, `npm run build:web` and `npm test`. Run the API in mock mode and open the workspace at `http://localhost:5173`. Exercise signup, team invitations by manual token, provisioning, agent setup, inventory search and campaign controls.
2. Stop the mock API. Use a separate database for the live run, or leave `DATABASE_URL` empty for a disposable in-memory session. Existing mock organizations contain simulated provider IDs. Keep the live API running throughout a session if using in-memory storage.
3. Put the trial key in the ignored root `.env` as `OMNIDIMENSION_API_KEY`, set `OMNIDIMENSION_MOCK=false`, and remove any overriding `OMNIDIMENSION_MOCK` value in the API terminal. Restart the API. Start with a fresh signup and supply the required owner phone for live provisioning.
4. Verify child provisioning, agent creation and reads first. Check carrier eligibility, credits and line capacity before testing a number purchase or a controlled call to an authorized destination. Verify call history and transcripts after the call finishes.
5. Keep payment sandbox checks separate from live voice fulfillment. Hosted checkout needs separate gateway keys and approved unit prices. Carrier redirect verification may require a provider-approved HTTPS return URL even with the rest of the app running locally.

Production hosting should serve web/dist with a fallback to index.html for client routes and reverse-proxy /api/* to the existing Fastify API, stripping the /api prefix.
