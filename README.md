# Docent

Ask questions about your PDFs. Every answer cites the page it came from, and clicking a
citation opens the PDF with the passage highlighted.

Docent is built as a few small services. That's deliberate: they show how a real distributed
system fits together, and they map one-to-one onto Azure (see [infra/README.md](infra/README.md)).

## Demo

https://github.com/user-attachments/assets/09999828-c0b8-46b5-a660-5871671df592

Upload the sample handbook, ask a question, and open the cited pages. The file is also in [docs/demo.mp4](docs/demo.mp4).

## Architecture

```mermaid
flowchart TB
    browser["Browser<br/><small>React · Tailwind · shadcn</small>"]
    entra(["Microsoft Entra ID<br/><small>sign-in (on Azure)</small>"])
    web["web<br/><small>nginx: static app + /api proxy</small>"]
    gateway["gateway<br/><small>FastAPI · auth · proxy · SSE</small>"]
    ingestion["ingestion<br/><small>FastAPI · upload · search</small>"]
    chat["chat<br/><small>FastAPI · RAG · streamed answers</small>"]
    worker["ingestion-worker<br/><small>Celery: extract · OCR · chunk · embed</small>"]
    rabbit[("RabbitMQ<br/><small>Celery jobs + docent.events exchange</small>")]
    blob[("Blob Storage<br/><small>PDFs + cached OCR · Azurite locally</small>")]
    ai(["Azure AI<br/><small>Document Intelligence OCR<br/>Foundry embeddings + chat model</small>"])
    pg[("PostgreSQL + pgvector<br/><small>one schema per service</small>")]

    browser -- "HTTPS (HTTP locally)" --> web
    browser -. "sign-in, access token" .-> entra
    web -- /api --> gateway
    gateway -. "signing keys (JWKS)" .-> entra
    gateway -- "user identity + internal token" --> ingestion
    gateway -- "user identity + internal token" --> chat
    chat -- /internal/search --> ingestion
    ingestion -- "PDFs: store, serve, delete" --> blob
    ingestion -- "jobs + document events" --> rabbit
    rabbit -- jobs --> worker
    worker -- progress events --> rabbit
    rabbit -- "docent.events → live SSE" --> gateway
    worker -- "read PDFs, cache OCR" --> blob
    worker -- "OCR, passage embeddings" --> ai
    ingestion -- query embeddings --> ai
    chat -- answers --> ai
    ingestion --> pg
    worker --> pg
    chat --> pg
```

| Service            | Job                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------- |
| `gateway`          | The only public API. Signs users in (Entra ID), forwards requests with the user's identity, streams live events. |
| `ingestion`        | Uploads, document list, PDF download, search (full-text, plus vectors when embeddings are configured). |
| `ingestion-worker` | Celery worker: extract text → OCR scanned pages → split into passages → embed → index. |
| `chat`             | Conversations, retrieval and answers, streamed over SSE.                               |
| `web`              | React app served by nginx, which also proxies `/api` to the gateway.                   |

## Run it locally

Needs Docker (Docker Desktop or Colima).

```sh
docker compose up -d --build
open http://localhost:8080
```

On an empty library, click **Try the sample handbook** (or drop in any PDF) and ask a question. With no Azure settings, the
app runs fully offline: there's no sign-in, and the answers are automated responses that
quote the best-matching passages. Copy `.env.example` to `.env` to connect Azure AI Foundry,
Document Intelligence or Entra ID.

Useful local URLs:

- RabbitMQ management UI: http://localhost:15672 (docent / docent)
- Gateway, called directly without nginx: http://localhost:8000/api/config

## Deploy to Azure

```sh
az login
infra/deploy.sh
```

[`infra/deploy.sh`](infra/deploy.sh) creates the whole stack in one resource group:
Container Apps for the six containers, PostgreSQL Flexible Server with pgvector, Blob
Storage, Document Intelligence, `gpt-4.1-mini` and `text-embedding-3-small` on Azure AI
Foundry, and Entra ID sign-in limited to assigned users. The apps reach Azure with a managed
identity, so there are no storage or model keys. [infra/README.md](infra/README.md) covers
the cost guardrails, every setting, and how to tear it all down.

A live deployment runs at https://web.greenpebble-5a7e446c.eastasia.azurecontainerapps.io
(sign-in limited to assigned users). Its subscription can't create model deployments yet, so
until it can, it answers with quoted passages found by full-text search rather than
`gpt-4.1-mini`. Rerunning `infra/deploy.sh` once the models are available switches it to model
answers. The first request after a quiet spell takes up to a minute while the apps scale up
from zero.

## Develop

```sh
uv sync --all-packages           # Python workspace (libs/common + services/*)
uv run pytest -q                 # tests
uv run ruff check services libs  # lint
cd frontend && pnpm install && pnpm dev   # Vite on :5173, proxies /api to the gateway on :8000
```
