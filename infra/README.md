# Deploying Docent to Azure

Every piece of the local stack maps to an Azure service. The code doesn't change between
the two. Only environment variables do.

| Local (docker compose)   | Azure                                                     | Configured with                                   |
| ------------------------ | --------------------------------------------------------- | ------------------------------------------------- |
| `postgres` (pgvector)    | Azure Database for PostgreSQL Flexible Server (B1ms)      | `DATABASE_URL`                                    |
| `azurite`                | Azure Blob Storage (Standard LRS)                         | `AZURE_STORAGE_ACCOUNT_URL` or `..._CONNECTION_STRING` |
| `rabbitmq`               | RabbitMQ container in Azure Container Apps                | `RABBITMQ_URL`                                    |
| `gateway`, `ingestion`, `ingestion-worker`, `chat`, `web` | Azure Container Apps (images in Azure Container Registry) | see below |
| no OCR                   | Azure AI Document Intelligence (S0, `prebuilt-read`)      | `DOCINTEL_ENDPOINT`, `DOCINTEL_KEY`               |
| automated answers        | Azure AI Foundry model deployment (OpenAI-compatible v1)  | `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`        |
| full-text search only    | Azure AI Foundry embeddings deployment                    | `EMBEDDINGS_*`                                    |
| local single user        | Microsoft Entra ID                                        | `ENTRA_*`                                         |
| `.env`                   | Azure Key Vault secrets referenced by the container apps  |                                                   |

## 1. Resources

One resource group, one region. Create:

1. **Container Registry** (Basic). Build and push the five images:
   ```sh
   az acr login -n <registry>
   for pkg in gateway ingestion chat; do
     docker buildx build --platform linux/amd64 -f docker/python.Dockerfile \
       --build-arg PACKAGE=docent-$pkg -t <registry>.azurecr.io/docent-$pkg:1 --push .
   done
   docker buildx build --platform linux/amd64 -t <registry>.azurecr.io/docent-web:1 --push frontend
   ```
   The worker reuses the `docent-ingestion` image with a different command.
2. **PostgreSQL Flexible Server**. Allow-list the vector extension first: set the server
   parameter `azure.extensions` to `VECTOR`. The ingestion service runs
   `CREATE EXTENSION vector` on startup. Connection string:
   `postgresql+psycopg://<user>:<password>@<server>.postgres.database.azure.com:5432/docent?sslmode=require`
   To go passwordless, enable Microsoft Entra authentication on the server, add each app's
   managed identity as a database role, drop the password from the URL (the user is the
   identity's name) and set `DATABASE_ENTRA_AUTH=true`.
3. **Storage account**, plus a private `documents` container. The service creates the
   container on startup if it can. Prefer managed identity: give each ingestion container
   app's identity the *Storage Blob Data Contributor* role and set
   `AZURE_STORAGE_ACCOUNT_URL=https://<account>.blob.core.windows.net`. No keys are needed.
4. **Document Intelligence** (optional, S0) and an **Azure AI Foundry** resource with a chat
   model deployment and, optionally, an embeddings deployment (`text-embedding-3-small`; 1536
   dimensions are requested explicitly). Base URL format:
   `https://<resource>.openai.azure.com/openai/v1/`. `LLM_MODEL` is the deployment name.
   Leave `LLM_API_KEY` / `EMBEDDINGS_API_KEY` empty to sign in with the app's managed
   identity instead. That needs the *Cognitive Services OpenAI User* role on the resource,
   and it keeps working when key auth is disabled. For OpenAI reasoning models (o-series,
   gpt-5), set `LLM_MAX_TOKENS_PARAM=max_completion_tokens`.
5. **Key Vault**: store `INTERNAL_TOKEN` (a long random string), the database password and
   model keys there, and reference them as Container Apps secrets.

## 2. Container Apps

One Container Apps environment. It needs a custom VNet so RabbitMQ can use TCP ingress.

| App                | Image              | Command                                                              | Ingress                  |
| ------------------ | ------------------ | -------------------------------------------------------------------- | ------------------------ |
| `rabbitmq`         | `rabbitmq:4-alpine` | default                                                              | internal, TCP 5672       |
| `ingestion`        | `docent-ingestion` | `uvicorn ingestion.main:app --host 0.0.0.0 --port 8000`              | internal, HTTP 8000      |
| `ingestion-worker` | `docent-ingestion` | `celery -A ingestion.broker worker --loglevel INFO --concurrency 2`  | none                     |
| `chat`             | `docent-chat`      | `uvicorn chat.main:app --host 0.0.0.0 --port 8000`                   | internal, HTTP 8000      |
| `gateway`          | `docent-gateway`   | `uvicorn gateway.main:app --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips *` | internal, HTTP 8000 |
| `web`              | `docent-web`       | default (nginx)                                                      | **external**, HTTP 8080  |

Give every Python app `DATABASE_URL`, `RABBITMQ_URL` (`amqp://<user>:<pass>@rabbitmq:5672//`),
`INTERNAL_TOKEN` and `LOG_LEVEL`. Then add the per-app settings from `docker-compose.yml`,
with internal URLs such as `http://ingestion` and `http://chat`. Set `GATEWAY_URL=http://gateway` on `web`.
The SPA and API share one origin through nginx, so there is no CORS to configure.

Scale the worker independently of everything else. `--concurrency` controls parallel PDFs
per replica. Celery acknowledges each job only after it finishes, so a replica killed mid-job
hands the job to another one.

## 3. Entra ID sign-in

Register two apps in the tenant (Entra admin center → App registrations):

1. **Docent API**
   - Expose an API: set the Application ID URI to `api://<api-client-id>` and add a delegated
     scope named `access_as_user`.
   - In the Manifest, set `"requestedAccessTokenVersion": 2` (older portals call it
     `accessTokenAcceptedVersion`). The gateway accepts only v2 tokens, with the
     `https://login.microsoftonline.com/<tenant>/v2.0` issuer.
2. **Docent Web**
   - Platform: *Single-page application*, with redirect URI `https://<web app FQDN>`. Add
     `http://localhost:8080` for local testing.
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

## Costs on the free account

PostgreSQL B1ms, 5 GB of Blob Storage and 500 Document Intelligence pages a month are
included in the 12-month free services. Container Apps includes a monthly free grant of
vCPU-seconds and requests. Model calls on Foundry are pay-as-you-go and come out of the
$200 credit. A small model such as `gpt-4.1-mini` or `DeepSeek-V3.2` costs cents for a demo.
Set a budget alert on the resource group.
