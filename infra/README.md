# Deploying Docent to Azure

Every piece of the local stack maps to an Azure service. The code doesn't change between
the two. Only environment variables do.

| Local (docker compose)   | Azure                                                     | Configured with                                   |
| ------------------------ | --------------------------------------------------------- | ------------------------------------------------- |
| `postgres` (pgvector)    | Azure Database for PostgreSQL Flexible Server (Burstable B1ms) | `DATABASE_URL`                               |
| `azurite`                | Azure Blob Storage (Standard, LRS, Hot)                   | `AZURE_STORAGE_ACCOUNT_URL` or `..._CONNECTION_STRING` |
| `rabbitmq`               | RabbitMQ container in Azure Container Apps                | `RABBITMQ_URL`                                    |
| `gateway`, `ingestion`, `ingestion-worker`, `chat`, `web` | Azure Container Apps (Consumption) | see below                                   |
| no OCR                   | Azure AI Document Intelligence (`prebuilt-read`)          | `DOCINTEL_ENDPOINT`, `DOCINTEL_KEY`               |
| automated answers        | Azure AI Foundry model deployment (OpenAI-compatible v1)  | `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`        |
| full-text search only    | Azure AI Foundry embeddings deployment                    | `EMBEDDINGS_*`                                    |
| local single user        | Microsoft Entra ID                                        | `ENTRA_*`                                         |
| `.env`                   | Container Apps secrets (optionally backed by Key Vault)   |                                                   |

## Quick start: `infra/deploy.sh`

[`deploy.sh`](deploy.sh) creates everything below with the Azure CLI, using the cheap
settings from section 0, and is safe to re-run:

```sh
az login
infra/deploy.sh          # infrastructure, Entra sign-in, images and apps
infra/deploy.sh apps     # later: rebuild the images and roll out a new version
```

What it sets up, in one resource group `rg-docent`:

- East Asia for everything except the AI models, which go to South India. Pay-per-token
  (Global Standard) model quota isn't offered to every subscription in every region, and a
  free trial often has no PostgreSQL B1ms capacity in a region even when the SKU is listed. Override with `LOCATION`/`AI_LOCATION`.
- One user-assigned managed identity for every app: it pulls images (AcrPull) and signs in to
  Blob Storage, Document Intelligence and the models. No storage or model keys exist anywhere.
- Container Apps secrets for the three values that are secrets: the database URL (with its
  password), the RabbitMQ URL and `INTERNAL_TOKEN`. They're generated once and kept in
  `infra/.deploy.env`, which git ignores.
- `gpt-4.1-mini` and `text-embedding-3-small` as Global Standard deployments with a low
  tokens-per-minute limit, Document Intelligence on the free F0 tier, PostgreSQL B1ms,
  Standard LRS storage, a Basic container registry and a Log Analytics workspace capped at
  0.1 GB a day.
- Entra app registrations for the API and the web app, with **Assignment required** on the
  API and you as its only assigned user, and `AUTH_MODE=entra` on the gateway.

The Azure CLI can't pass container arguments that start with `-`, so uvicorn and Celery take
their options from environment variables (`UVICORN_HOST`, `UVICORN_PORT`,
`FORWARDED_ALLOW_IPS`, `APP`, `CELERY_WORKER_CONCURRENCY`) instead of the flags used in
`docker-compose.yml`.

The rest of this guide explains each piece, for doing it by hand or changing it.

## 0. Cost guardrails (do these first)

Prices change; check the [pricing calculator](https://azure.microsoft.com/pricing/calculator/)
for your region before creating anything.

**How the free account protects you.** A new free account has a spending limit: when the
credit runs out or its 30 days end, Azure disables the subscription instead of charging your
card. *Upgrading to pay-as-you-go removes that limit*, and budgets only send alerts, they
never stop spending. Don't upgrade until the guardrails below are in place.

1. **One resource group, one region.** Put everything in `rg-docent`. Deleting the group
   removes every resource and its cost in one step.
2. **Budget with alerts.** Cost Management → Budgets → Add, on the subscription: a small
   monthly amount (say the equivalent of $10) with email alerts at 50%, 80% and 100% actual,
   and 100% forecast. New subscriptions can take a day or two before budgets show data.
3. **Azure Policy (Deny), assigned to the subscription:**
   - *Allowed locations*: only your region.
   - *Allowed resource types*: only what Docent uses: `Microsoft.App/*`,
     `Microsoft.DBforPostgreSQL/flexibleServers`, `Microsoft.Storage/storageAccounts`,
     `Microsoft.CognitiveServices/accounts`, `Microsoft.KeyVault/vaults`,
     `Microsoft.OperationalInsights/workspaces`, and `Microsoft.ContainerRegistry/registries`
     if you use ACR. This blocks accidental VMs, NAT gateways, firewalls and AKS clusters.
   - *Storage accounts should be limited by allowed SKUs*: `Standard_LRS`.
4. **Defender for Cloud:** Environment settings → your subscription → leave every paid
   Defender plan **Off**. Portal wizards sometimes offer a trial that converts to paid.
5. **Know the expensive switches** and avoid them:

   | Setting | Cheap choice | Expensive mistake |
   | --- | --- | --- |
   | Container Apps environment | Consumption only | Adding a Dedicated workload profile (billed per node, around the clock) |
   | Container Apps replicas | `minReplicas 0`, `maxReplicas 1` | The default `maxReplicas` of 10; `minReplicas 1` on every app |
   | Foundry deployment type | Global Standard (pay per token), low tokens-per-minute limit | Provisioned throughput (billed hourly even when idle) |
   | Foundry model | a small model (e.g. `gpt-4.1-mini` or `gpt-4.1-nano`) | large reasoning models |
   | Postgres | Burstable B1ms, 32 GiB, storage auto-grow off, HA off, geo-redundant backup off | General Purpose tiers, zone-redundant HA |
   | Storage account | Standard, LRS, Hot | GRS / RA-GRS (the portal default) |
   | Networking | no NAT gateway, no extra public IPs | NAT gateway (hourly + per GB) |
   | Log Analytics | daily cap (e.g. 0.1 GB/day), 30-day retention | a crash-looping app logging gigabytes |

**What's free on the free account** (check the
[free services list](https://azure.microsoft.com/pricing/free-services/) for current
amounts): 12 months of PostgreSQL Flexible Server B1ms (750 hours, 32 GiB storage) and 5 GB
of LRS Hot blob storage; a monthly Container Apps grant of vCPU-seconds, GiB-seconds and
requests; 5 GB/month of Log Analytics ingestion; Document Intelligence F0. Model tokens,
Container Registry and Document Intelligence S0 come out of the credit.

**What it costs while nobody uses it.** Four of the six apps scale to zero. RabbitMQ (0.25
vCPU, 0.5 GiB) and the Celery worker (0.5 vCPU, 1 GiB) keep one replica each, which is about
1.9 million vCPU-seconds and 3.9 million GiB-seconds a month, well past the free grant. That
comes to roughly $16 to $55 a month, depending on whether Azure bills the replicas at the idle
or the active rate, plus about $5 for the Basic registry. Storage costs cents, and PostgreSQL
B1ms is free for the first 12 months. Altogether that's about $0.70 to $2 a day.
`infra/deploy.sh pause` scales RabbitMQ and the worker to zero between demos, leaving only the
registry and storage; `infra/deploy.sh resume` brings them back (uploads aren't processed
while paused).

**Limits inside the app.** These cap what one user can make the paid services do. Set
them on the container apps; `0` turns a limit off.

| Setting (app) | Default | What it caps |
| --- | --- | --- |
| `MAX_UPLOAD_MB` (ingestion and gateway), `MAX_REQUEST_MB` (gateway) | 50 / 55 | upload size (the web app reads it from `/api/config`); `deploy.sh` uses 10 / 12 |
| `MAX_PDF_PAGES` (ingestion, worker) | 300 | longer PDFs are rejected before OCR or embedding |
| `MAX_OCR_PAGES` (worker) | 50 | scanned pages sent to Document Intelligence per PDF |
| `DAILY_UPLOAD_LIMIT` (ingestion) | 50 | uploads per user per 24 hours (deleting doesn't give them back) |
| `DAILY_QUESTION_LIMIT` (chat) | 200 | questions per user per 24 hours (likewise) |
| `LLM_MAX_TOKENS`, `HISTORY_MESSAGES`, `MAX_HISTORY_CHARS`, `TOP_K` (chat) | 1500, 8, 8000, 6 | tokens per answer |

OCR results are cached next to the PDF in Blob Storage, so a retried job never pays for
OCR twice.

## 1. Resources

Create these in `rg-docent`, in one region.

1. **Container images.** Build four images: `docent-gateway`, `docent-ingestion`,
   `docent-chat` and `docent-web`. The worker reuses `docent-ingestion` with a different
   command.
   - *Free option:* push them to GitHub Container Registry as public packages (the code is
     public already, and the images hold no secrets):
     ```sh
     echo "$GITHUB_TOKEN" | docker login ghcr.io -u <github-user> --password-stdin
     for pkg in gateway ingestion chat; do
       docker buildx build --platform linux/amd64 -f docker/python.Dockerfile \
         --build-arg PACKAGE=docent-$pkg -t ghcr.io/<github-user>/docent-$pkg:1 --push .
     done
     docker buildx build --platform linux/amd64 -t ghcr.io/<github-user>/docent-web:1 --push frontend
     ```
   - *Azure option:* Azure Container Registry (Basic) bills a small daily fee from the
     credit. Push with `az acr login -n <registry>` and `<registry>.azurecr.io/...` tags, and
     give each container app's managed identity the **AcrPull** role on the registry.
2. **PostgreSQL Flexible Server**: Burstable `Standard_B1ms`, 32 GiB, storage auto-grow off,
   high availability off, geo-redundant backup off.
   - Networking: public access, with "Allow public access from any Azure service" enabled
     (or VNet integration). The server accepts no connections until you choose one.
   - Server parameters: add `VECTOR` to `azure.extensions`.
   - Connect as the admin once and run `CREATE DATABASE docent;`, then, in `docent`,
     `CREATE EXTENSION vector;`. The services also try to create the extension on startup,
     but a non-admin role may not be allowed to.
   - Connection string:
     `postgresql+psycopg://<user>:<password>@<server>.postgres.database.azure.com:5432/docent?sslmode=require`
   - To go passwordless, enable Microsoft Entra authentication on the server, add each app's
     managed identity as a database role, drop the password from the URL (the user is the
     identity's name) and set `DATABASE_ENTRA_AUTH=true`.
3. **Storage account**: Standard, **LRS**, Hot; versioning off. Create a private
   `documents` container. The service creates it on startup if it can. Prefer managed
   identity: give the `ingestion` and `ingestion-worker` identities the *Storage Blob Data
   Contributor* role and set `AZURE_STORAGE_ACCOUNT_URL=https://<account>.blob.core.windows.net`.
4. **Document Intelligence** (optional, only needed for scanned PDFs). The free **F0** tier
   includes 500 pages a month but only reads the first two pages of each document; **S0**
   bills per page. Leave `DOCINTEL_KEY` empty to use managed identity, with the
   *Cognitive Services User* role on the resource for `ingestion-worker`.
5. **Azure AI Foundry** (optional): a chat model deployment and, optionally, an embeddings
   deployment (`text-embedding-3-small`; 1536 dimensions are requested explicitly). Choose
   the **Global Standard** deployment type and a low tokens-per-minute limit. Base URL:
   `https://<resource>.openai.azure.com/openai/v1/`; `LLM_MODEL` is the deployment name.
   Leave `LLM_API_KEY` / `EMBEDDINGS_API_KEY` empty to sign in with the app's managed
   identity, which needs the *Cognitive Services OpenAI User* role on the resource (check the
   role for non-OpenAI catalog models). For OpenAI reasoning models (o-series, gpt-5), set
   `LLM_MAX_TOKENS_PARAM=max_completion_tokens`.
6. **Secrets**: `INTERNAL_TOKEN` (`openssl rand -hex 32`), the database URL, the RabbitMQ
   password and any model keys go in as Container Apps secrets, and environment variables
   point at them (`secretref:`), never at plain text. `deploy.sh` stores them directly in
   Container Apps. For rotation and auditing, keep them in a Key Vault (Standard) instead:
   give the apps' identity the *Key Vault Secrets User* role and make the Container Apps
   secrets Key Vault references.

## 2. Container Apps

One Container Apps environment on the **Consumption** plan. Its Log Analytics workspace
gets a daily cap (see section 0), or create the environment with logs turned off.

| App                | Image              | Command                                                              | Ingress | Scale |
| ------------------ | ------------------ | -------------------------------------------------------------------- | ------- | ----- |
| `rabbitmq`         | `rabbitmq:4-alpine` (imported into the registry) | default                                                             | internal, TCP, target and exposed port 5672 | 0.25 vCPU / 0.5 GiB, min 1, max 1 |
| `ingestion`        | `docent-ingestion` | `uvicorn ingestion.main:app --host 0.0.0.0 --port 8000`              | internal, HTTP 8000, allow insecure | min 0, max 1 |
| `ingestion-worker` | `docent-ingestion` | `celery -A ingestion.broker worker --loglevel INFO --concurrency 2`  | none | 0.5 vCPU / 1 GiB, min 1, max 1 |
| `chat`             | `docent-chat`      | `uvicorn chat.main:app --host 0.0.0.0 --port 8000`                   | internal, HTTP 8000, allow insecure | min 0, max 1 |
| `gateway`          | `docent-gateway`   | `uvicorn gateway.main:app --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips *` | internal, HTTP 8000, allow insecure | min 0, max 1 |
| `web`              | `docent-web`       | default (nginx)                                                      | **external**, HTTP 8080 | min 0, max 1 |

- **Allow insecure** on the internal HTTP apps lets them call each other at `http://<app>`;
  otherwise Container Apps redirects plain HTTP to HTTPS and the internal calls fail. The
  traffic stays inside the environment.
- **RabbitMQ** needs `RABBITMQ_DEFAULT_USER` and `RABBITMQ_DEFAULT_PASS` (from Key Vault);
  without them it only has `guest`, which can't log in remotely. If the portal won't accept
  TCP ingress for your environment, recreate the environment with a custom VNet (the VNet
  itself is free; don't add a NAT gateway). Queued jobs live in the container, so a restart
  loses them; documents left waiting can be retried from the app after 20 minutes.
- **Never make `gateway` or `rabbitmq` external.** `--forwarded-allow-ips *` is only safe
  because the gateway is reachable from inside the environment alone.
- The **worker** stays at one replica so it can pick up jobs. To save more, scale it to 0
  when you're not demoing, or add a KEDA `rabbitmq` scale rule on the `ingestion` queue.
- The Python APIs answer `GET /healthz`. Container Apps' default TCP probes are enough to
  start with; add HTTP probes on `/healthz` (port 8000) for faster detection of a hung app.
- With `minReplicas 0`, the first request after a quiet spell waits for containers to start
  (about 10 to 30 seconds). Set `--min-replicas 1` on `web` and `gateway` if that matters
  more than the small idle charge.
- Container Apps ends HTTP requests after 240 seconds. The live-updates stream reconnects on
  its own when that happens, and answers finish well within it.

Environment variables per app (secrets as `secretref:`):

| App | Needs |
| --- | --- |
| `gateway` | `RABBITMQ_URL`, `INTERNAL_TOKEN`, `INGESTION_URL=http://ingestion`, `CHAT_URL=http://chat`, `AUTH_MODE`, `ENTRA_*` |
| `ingestion`, `ingestion-worker` | `DATABASE_URL`, `RABBITMQ_URL`, `INTERNAL_TOKEN`, storage, `DOCINTEL_*`, `EMBEDDINGS_*`, limits |
| `chat` | `DATABASE_URL`, `INTERNAL_TOKEN`, `INGESTION_URL=http://ingestion`, `LLM_*`, limits |
| `web` | `GATEWAY_URL=http://gateway` |
| all Python apps | `LOG_LEVEL=WARNING` in Azure keeps log volume down |

`RABBITMQ_URL` is `amqp://<user>:<pass>@rabbitmq:5672//`. Compare with
`docker-compose.yml` for the full list. The SPA and API share one origin through nginx, so
there is no CORS to configure.

Celery acknowledges each job only after it finishes, so a worker killed mid-job hands the job
to the next one.

## 3. Entra ID sign-in

Register two apps in the tenant (Entra admin center → App registrations), both
**single tenant**:

1. **Docent API**
   - Expose an API: set the Application ID URI to `api://<api-client-id>` and add a delegated
     scope named `access_as_user`.
   - In the Manifest, set `"requestedAccessTokenVersion": 2` (older portals call it
     `accessTokenAcceptedVersion`). The gateway accepts only v2 tokens, with the
     `https://login.microsoftonline.com/<tenant>/v2.0` issuer.
   - Enterprise applications → Docent API → Properties: set **Assignment required** to
     **Yes**, then add the users allowed in under Users and groups. Otherwise anyone in the
     tenant can sign in and use your model credit.
2. **Docent Web**
   - Platform: *Single-page application*, with redirect URI `https://<web app FQDN>` (no
     trailing slash). Add `http://localhost:8080` for local testing.
   - API permissions: add `Docent API → access_as_user` and grant admin consent.

Then set these on the `gateway` app:

```
AUTH_MODE=entra
ENTRA_TENANT_ID=<tenant id>
ENTRA_API_CLIENT_ID=<Docent API client id>
ENTRA_SPA_CLIENT_ID=<Docent Web client id>
```

The web app reads these from `/api/config` at startup, so the same image works in every
environment. The gateway refuses to start if `AUTH_MODE=entra` is missing any of the three
values, or if they are set while the mode is `local`, so a typo can't silently turn sign-in off.
`AUTH_MODE=local` means one shared "Local Developer" user and no sign-in. Never use it on a
public deployment.

Every Python service also refuses to start without an `INTERNAL_TOKEN` of 16+ characters.

## 4. Tear down

Delete the `rg-docent` resource group. Key Vault keeps a soft-deleted copy for its retention
period (no charge); purge it if you want to reuse the name. The Entra app registrations live
in the tenant and are free; delete them separately if you like.
