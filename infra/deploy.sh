#!/usr/bin/env bash
# Deploy Docent to Azure Container Apps with the Azure CLI. Safe to re-run: existing
# resources are kept and the container apps are updated to freshly built images.
#
#   az login && infra/deploy.sh            # everything
#   infra/deploy.sh apps                    # only rebuild images and update the apps
#   infra/deploy.sh pause / resume          # stop / restart what costs money while idle
#
# Everything lives in one resource group (delete it to remove every resource and its cost).
# Generated names and passwords are kept in infra/.deploy.env (git-ignored).
# See infra/README.md for what each resource costs and why these settings were chosen.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
STATE="$ROOT/infra/.deploy.env"
cd "$ROOT"

RG=${RG:-rg-docent}
LOCATION=${LOCATION:-eastasia}
# Pay-per-token (Global Standard) model quota isn't offered to every subscription in every
# region; free-trial subscriptions get it in fewer places.
AI_LOCATION=${AI_LOCATION:-southindia}
CHAT_MODEL=${CHAT_MODEL:-gpt-4.1-mini}
CHAT_MODEL_VERSION=${CHAT_MODEL_VERSION:-2025-04-14}
EMBED_MODEL=${EMBED_MODEL:-text-embedding-3-small}
EMBED_MODEL_VERSION=${EMBED_MODEL_VERSION:-1}
# Deployment capacity in thousands of tokens per minute. Kept low on purpose.
CHAT_TPM=${CHAT_TPM:-10}
EMBED_TPM=${EMBED_TPM:-20}

log() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
exists() { "$@" >/dev/null 2>&1; }
rand() { openssl rand -hex "$1"; }

# --- names and secrets, generated once ---------------------------------------------------
# shellcheck source=/dev/null
if [[ -f "$STATE" ]]; then source "$STATE"; fi
SUFFIX=${SUFFIX:-$(rand 3)}
PG_PASSWORD=${PG_PASSWORD:-$(rand 16)}
RABBIT_PASSWORD=${RABBIT_PASSWORD:-$(rand 16)}
INTERNAL_TOKEN=${INTERNAL_TOKEN:-$(rand 32)}
cat >"$STATE" <<EOF
SUFFIX=$SUFFIX
PG_PASSWORD=$PG_PASSWORD
RABBIT_PASSWORD=$RABBIT_PASSWORD
INTERNAL_TOKEN=$INTERNAL_TOKEN
${API_APP_ID:+API_APP_ID=$API_APP_ID}
${SPA_APP_ID:+SPA_APP_ID=$SPA_APP_ID}
${PG:+PG=$PG}
EOF
chmod 600 "$STATE"

ACR=acrdocent$SUFFIX
PG=${PG:-pg-docent-$SUFFIX}
STORAGE=stdocent$SUFFIX
AI=ai-docent-$SUFFIX
DOCINTEL=di-docent-$SUFFIX
LAW=log-docent
ENV=cae-docent
IDENTITY=id-docent

save() { grep -v "^$1=" "$STATE" >"$STATE.tmp" || true; echo "$1=$2" >>"$STATE.tmp"; mv "$STATE.tmp" "$STATE"; }

# --- shared infrastructure ----------------------------------------------------------------
infra() {
  log "Resource group $RG ($LOCATION)"
  exists az group show -n "$RG" || az group create -n "$RG" -l "$LOCATION" -o none

  log "Managed identity used by every app"
  exists az identity show -g "$RG" -n "$IDENTITY" || az identity create -g "$RG" -n "$IDENTITY" -l "$LOCATION" -o none

  log "Log Analytics (30-day retention, 0.1 GB/day cap)"
  exists az monitor log-analytics workspace show -g "$RG" -n "$LAW" ||
    az monitor log-analytics workspace create -g "$RG" -n "$LAW" -l "$LOCATION" --retention-time 30 --quota 0.1 -o none

  log "Container registry (Basic)"
  exists az acr show -n "$ACR" ||
    az acr create -g "$RG" -n "$ACR" -l "$LOCATION" --sku Basic --admin-enabled false -o none
  exists az acr repository show -n "$ACR" --image rabbitmq:4-alpine ||
    az acr import -n "$ACR" --source docker.io/library/rabbitmq:4-alpine --image rabbitmq:4-alpine

  log "Storage account (Standard LRS, private)"
  exists az storage account show -g "$RG" -n "$STORAGE" ||
    az storage account create -g "$RG" -n "$STORAGE" -l "$LOCATION" --sku Standard_LRS --kind StorageV2 \
      --access-tier Hot --allow-blob-public-access false --min-tls-version TLS1_2 -o none

  log "PostgreSQL Flexible Server (Burstable B1ms, 32 GiB, no HA, no geo backup)"
  if ! exists az postgres flexible-server show -g "$RG" -n "$PG"; then
    az postgres flexible-server create -g "$RG" -n "$PG" -l "$LOCATION" \
      --tier Burstable --sku-name Standard_B1ms --storage-size 32 --storage-auto-grow Disabled \
      --zonal-resiliency Disabled --geo-redundant-backup Disabled --version 17 \
      --admin-user docent --admin-password "$PG_PASSWORD" \
      --public-access 0.0.0.0 --yes -o none
  fi
  # Public endpoint, but the firewall admits only Azure services (the special 0.0.0.0 rule).
  if [[ $(az postgres flexible-server show -g "$RG" -n "$PG" --query network.publicNetworkAccess -o tsv) != Enabled ]]; then
    az postgres flexible-server update -g "$RG" -n "$PG" --public-access Enabled -o none
  fi
  exists az postgres flexible-server firewall-rule show -g "$RG" -s "$PG" -n AllowAzureServices ||
    az postgres flexible-server firewall-rule create -g "$RG" -s "$PG" -n AllowAzureServices \
      --start-ip-address 0.0.0.0 --end-ip-address 0.0.0.0 -o none
  exists az postgres flexible-server db show -g "$RG" -s "$PG" -n docent ||
    az postgres flexible-server db create -g "$RG" -s "$PG" -n docent -o none
  az postgres flexible-server parameter set -g "$RG" -s "$PG" -n azure.extensions --value VECTOR -o none

  log "Document Intelligence (F0: free, 500 pages a month, first 2 pages of each PDF)"
  exists az cognitiveservices account show -g "$RG" -n "$DOCINTEL" ||
    az cognitiveservices account create -g "$RG" -n "$DOCINTEL" -l "$LOCATION" --kind FormRecognizer \
      --sku F0 --custom-domain "$DOCINTEL" --yes -o none

  log "Azure AI Foundry ($AI_LOCATION) with pay-per-token deployments"
  exists az cognitiveservices account show -g "$RG" -n "$AI" ||
    az cognitiveservices account create -g "$RG" -n "$AI" -l "$AI_LOCATION" --kind AIServices \
      --sku S0 --custom-domain "$AI" --yes -o none
  # Some subscriptions (often free trials) are refused model deployments. The app still
  # works without them: automated answers and full-text search. Re-run once that's fixed.
  model() {
    exists az cognitiveservices account deployment show -g "$RG" -n "$AI" --deployment-name "$1" ||
      az cognitiveservices account deployment create -g "$RG" -n "$AI" --deployment-name "$1" \
        --model-name "$1" --model-version "$2" --model-format OpenAI \
        --sku-name GlobalStandard --sku-capacity "$3" -o none ||
      echo "WARNING: couldn't deploy $1; continuing without it" >&2
  }
  model "$CHAT_MODEL" "$CHAT_MODEL_VERSION" "$CHAT_TPM"
  model "$EMBED_MODEL" "$EMBED_MODEL_VERSION" "$EMBED_TPM"

  log "Roles for the apps' identity (no keys anywhere)"
  local principal
  principal=$(az identity show -g "$RG" -n "$IDENTITY" --query principalId -o tsv)
  role() {
    az role assignment create --assignee-object-id "$principal" --assignee-principal-type ServicePrincipal \
      --role "$1" --scope "$2" -o none
  }
  role AcrPull "$(az acr show -n "$ACR" --query id -o tsv)"
  role "Storage Blob Data Contributor" "$(az storage account show -g "$RG" -n "$STORAGE" --query id -o tsv)"
  role "Cognitive Services User" "$(az cognitiveservices account show -g "$RG" -n "$DOCINTEL" --query id -o tsv)"
  role "Cognitive Services OpenAI User" "$(az cognitiveservices account show -g "$RG" -n "$AI" --query id -o tsv)"

  log "Container Apps environment (Consumption only)"
  if ! exists az containerapp env show -g "$RG" -n "$ENV"; then
    az containerapp env create -g "$RG" -n "$ENV" -l "$LOCATION" \
      --logs-workspace-id "$(az monitor log-analytics workspace show -g "$RG" -n "$LAW" --query customerId -o tsv)" \
      --logs-workspace-key "$(az monitor log-analytics workspace get-shared-keys -g "$RG" -n "$LAW" --query primarySharedKey -o tsv)" \
      -o none
  fi
}

# --- cost guardrails ------------------------------------------------------------------------
# A monthly budget that emails the subscription's owners (amount in the billing currency),
# and Azure Policy that refuses resources in other regions or of other types.
BUDGET=${BUDGET:-2000}
guardrails() {
  local sub
  sub=$(az account show --query id -o tsv)
  log "Budget alerts at 50%, 80% and 100% of $BUDGET a month, and 100% forecast"
  local notify='"operator": "GreaterThan", "contactRoles": ["Owner"], "contactEmails": [], "enabled": true'
  az rest --method PUT --headers Content-Type=application/json -o none \
    --url "https://management.azure.com/subscriptions/$sub/providers/Microsoft.Consumption/budgets/docent-monthly?api-version=2023-05-01" \
    --body "{\"properties\": {\"category\": \"Cost\", \"amount\": $BUDGET, \"timeGrain\": \"Monthly\",
      \"timePeriod\": {\"startDate\": \"$(date -u +%Y-%m-01T00:00:00Z)\"},
      \"notifications\": {
        \"actual50\": {$notify, \"threshold\": 50, \"thresholdType\": \"Actual\"},
        \"actual80\": {$notify, \"threshold\": 80, \"thresholdType\": \"Actual\"},
        \"actual100\": {$notify, \"threshold\": 100, \"thresholdType\": \"Actual\"},
        \"forecast100\": {$notify, \"threshold\": 100, \"thresholdType\": \"Forecasted\"}}}}"

  log "Azure Policy: only $LOCATION and $AI_LOCATION, only the resource types Docent uses"
  az policy assignment create -n docent-allowed-locations --display-name "Docent: allowed locations" \
    --policy e56962a6-4747-49cd-b67b-bf8b01975c4c --scope "/subscriptions/$sub" -o none \
    --params "{\"listOfAllowedLocations\": {\"value\": [\"$LOCATION\", \"$AI_LOCATION\"]}}"
  az policy assignment create -n docent-allowed-types --display-name "Docent: allowed resource types" \
    --policy a08ec900-254a-4555-9bf5-e42af04b5c5c --scope "/subscriptions/$sub" -o none \
    --params '{"listOfResourceTypesAllowed": {"value": ["Microsoft.App/managedEnvironments",
      "Microsoft.App/containerApps", "Microsoft.DBforPostgreSQL/flexibleServers",
      "Microsoft.Storage/storageAccounts", "Microsoft.CognitiveServices/accounts",
      "Microsoft.ContainerRegistry/registries", "Microsoft.OperationalInsights/workspaces",
      "Microsoft.ManagedIdentity/userAssignedIdentities", "Microsoft.KeyVault/vaults"]}}'
}

# --- Entra ID sign-in ----------------------------------------------------------------------
graph() { az rest --only-show-errors --headers Content-Type=application/json "$@"; }

entra() {
  local fqdn tenant user api_obj api_sp spa_obj scope_id
  fqdn="web.$(az containerapp env show -g "$RG" -n "$ENV" --query properties.defaultDomain -o tsv)"
  tenant=$(az account show --query tenantId -o tsv)
  user=$(az ad signed-in-user show --query id -o tsv)

  log "Entra app: Docent API"
  if [[ -z "${API_APP_ID:-}" ]]; then
    API_APP_ID=$(az ad app create --display-name "Docent API" --sign-in-audience AzureADMyOrg --query appId -o tsv)
    save API_APP_ID "$API_APP_ID"
  fi
  api_obj=$(az ad app show --id "$API_APP_ID" --query id -o tsv)
  scope_id=$(az ad app show --id "$API_APP_ID" --query "api.oauth2PermissionScopes[?value=='access_as_user'].id | [0]" -o tsv)
  [[ -n "$scope_id" ]] || scope_id=$(uuidgen | tr 'A-Z' 'a-z')
  graph --method PATCH --url "https://graph.microsoft.com/v1.0/applications/$api_obj" --body "{
    \"identifierUris\": [\"api://$API_APP_ID\"],
    \"api\": {\"requestedAccessTokenVersion\": 2, \"oauth2PermissionScopes\": [{
      \"id\": \"$scope_id\", \"value\": \"access_as_user\", \"type\": \"User\", \"isEnabled\": true,
      \"adminConsentDisplayName\": \"Use Docent\", \"adminConsentDescription\": \"Use Docent as the signed-in user\",
      \"userConsentDisplayName\": \"Use Docent\", \"userConsentDescription\": \"Use Docent as you\"}]}}"
  exists az ad sp show --id "$API_APP_ID" || az ad sp create --id "$API_APP_ID" -o none
  api_sp=$(az ad sp show --id "$API_APP_ID" --query id -o tsv)
  # Only users assigned to the app can get a token for it.
  graph --method PATCH --url "https://graph.microsoft.com/v1.0/servicePrincipals/$api_sp" \
    --body '{"appRoleAssignmentRequired": true}'
  if [[ -z $(graph --method GET --url "https://graph.microsoft.com/v1.0/servicePrincipals/$api_sp/appRoleAssignedTo" \
    --query "value[?principalId=='$user'].id | [0]" -o tsv) ]]; then
    graph --method POST --url "https://graph.microsoft.com/v1.0/servicePrincipals/$api_sp/appRoleAssignedTo" \
      --body "{\"principalId\": \"$user\", \"resourceId\": \"$api_sp\", \"appRoleId\": \"00000000-0000-0000-0000-000000000000\"}" -o none
  fi

  log "Entra app: Docent Web (redirect https://$fqdn)"
  if [[ -z "${SPA_APP_ID:-}" ]]; then
    SPA_APP_ID=$(az ad app create --display-name "Docent Web" --sign-in-audience AzureADMyOrg --query appId -o tsv)
    save SPA_APP_ID "$SPA_APP_ID"
  fi
  spa_obj=$(az ad app show --id "$SPA_APP_ID" --query id -o tsv)
  graph --method PATCH --url "https://graph.microsoft.com/v1.0/applications/$spa_obj" --body "{
    \"spa\": {\"redirectUris\": [\"https://$fqdn\", \"http://localhost:8080\"]},
    \"requiredResourceAccess\": [{\"resourceAppId\": \"$API_APP_ID\",
      \"resourceAccess\": [{\"id\": \"$scope_id\", \"type\": \"Scope\"}]}]}"
  exists az ad sp show --id "$SPA_APP_ID" || az ad sp create --id "$SPA_APP_ID" -o none
  sleep 20 # Entra replication before consent
  az ad app permission admin-consent --id "$SPA_APP_ID"

  ENTRA_TENANT_ID=$tenant
}

# --- images and apps -----------------------------------------------------------------------
apps() {
  local server tag id_res id_client storage_url db_url rabbit_url ai_url docintel_url
  server="$ACR.azurecr.io"
  tag="$(git rev-parse --short HEAD)-$(date +%Y%m%d%H%M%S)"

  log "Build and push images ($tag, linux/amd64)"
  az acr login -n "$ACR"
  for pkg in gateway ingestion chat; do
    docker buildx build --platform linux/amd64 -f docker/python.Dockerfile \
      --build-arg PACKAGE="docent-$pkg" -t "$server/docent-$pkg:$tag" --push .
  done
  docker buildx build --platform linux/amd64 -t "$server/docent-web:$tag" --push frontend

  id_res=$(az identity show -g "$RG" -n "$IDENTITY" --query id -o tsv)
  id_client=$(az identity show -g "$RG" -n "$IDENTITY" --query clientId -o tsv)
  storage_url="https://$STORAGE.blob.core.windows.net"
  db_url="postgresql+psycopg://docent:$PG_PASSWORD@$PG.postgres.database.azure.com:5432/docent?sslmode=require"
  rabbit_url="amqp://docent:$RABBIT_PASSWORD@rabbitmq:5672//"
  ai_url="https://$AI.openai.azure.com/openai/v1/"
  docintel_url="https://$DOCINTEL.cognitiveservices.azure.com/"
  [[ -n "${ENTRA_TENANT_ID:-}" ]] || ENTRA_TENANT_ID=$(az account show --query tenantId -o tsv)

  # Create or update one app.
  # Usage: app NAME IMAGE CPU MEMORY MIN MAX INGRESS PORT COMMAND ARG [ENV...]
  # The Azure CLI can't pass container arguments that start with "-", so uvicorn and Celery
  # take their options from environment variables (UVICORN_*, APP, CELERY_WORKER_*).
  app() {
    local name=$1 image=$2 cpu=$3 mem=$4 min=$5 max=$6 ingress=$7 port=$8 command=$9 arg=${10}
    shift 10
    # Written for macOS's bash 3.2: no empty arrays under `set -u`.
    local extra=()
    if [[ -n $command ]]; then extra+=(--command "$command" --args "$arg"); fi
    local secrets=(internal-token="$INTERNAL_TOKEN" database-url="$db_url" rabbitmq-url="$rabbit_url")
    if exists az containerapp show -g "$RG" -n "$name"; then
      log "Update $name"
      if [[ $name != web ]]; then
        az containerapp secret set -g "$RG" -n "$name" --secrets "${secrets[@]}" -o none
      fi
      az containerapp update -g "$RG" -n "$name" --image "$image" --cpu "$cpu" --memory "$mem" \
        --min-replicas "$min" --max-replicas "$max" ${extra[@]+"${extra[@]}"} \
        --replace-env-vars "$@" -o none
    else
      log "Create $name"
      if [[ $name != web ]]; then extra+=(--secrets "${secrets[@]}"); fi
      if [[ $ingress != none ]]; then extra+=(--ingress "$ingress" --target-port "$port"); fi
      az containerapp create -g "$RG" -n "$name" --environment "$ENV" --image "$image" \
        --registry-server "$server" --registry-identity "$id_res" --user-assigned "$id_res" \
        --cpu "$cpu" --memory "$mem" --min-replicas "$min" --max-replicas "$max" \
        ${extra[@]+"${extra[@]}"} --env-vars "$@" -o none
      if [[ $ingress == internal ]]; then
        # Plain HTTP between apps inside the environment (see infra/README.md).
        az containerapp ingress update -g "$RG" -n "$name" --allow-insecure -o none
      fi
    fi
  }

  local common=(INTERNAL_TOKEN=secretref:internal-token DATABASE_URL=secretref:database-url
    RABBITMQ_URL=secretref:rabbitmq-url LOG_LEVEL=WARNING AZURE_CLIENT_ID="$id_client"
    UVICORN_HOST=0.0.0.0 UVICORN_PORT=8000)
  # Only point the apps at model deployments that exist.
  deployed() { exists az cognitiveservices account deployment show -g "$RG" -n "$AI" --deployment-name "$1"; }
  local embed_env=() llm_env=()
  if deployed "$EMBED_MODEL"; then embed_env=(EMBEDDINGS_BASE_URL="$ai_url" EMBEDDINGS_MODEL="$EMBED_MODEL"); fi
  if deployed "$CHAT_MODEL"; then llm_env=(LLM_BASE_URL="$ai_url" LLM_MODEL="$CHAT_MODEL"); fi
  local ingestion_env=("${common[@]}" ${embed_env[@]+"${embed_env[@]}"} AZURE_STORAGE_ACCOUNT_URL="$storage_url"
    DOCINTEL_ENDPOINT="$docintel_url" MAX_UPLOAD_MB=10 MAX_PDF_PAGES=300 MAX_OCR_PAGES=50
    DAILY_UPLOAD_LIMIT=50)

  if ! exists az containerapp show -g "$RG" -n rabbitmq; then
    log "Create rabbitmq"
    az containerapp create -g "$RG" -n rabbitmq --environment "$ENV" --image "$server/rabbitmq:4-alpine" \
      --registry-server "$server" --registry-identity "$id_res" --user-assigned "$id_res" \
      --cpu 0.25 --memory 0.5Gi --min-replicas 1 --max-replicas 1 \
      --ingress internal --transport tcp --target-port 5672 --exposed-port 5672 \
      --secrets rabbit-pass="$RABBIT_PASSWORD" \
      --env-vars RABBITMQ_DEFAULT_USER=docent RABBITMQ_DEFAULT_PASS=secretref:rabbit-pass -o none
  fi

  app ingestion "$server/docent-ingestion:$tag" 0.25 0.5Gi 0 1 internal 8000 \
    uvicorn ingestion.main:app "${ingestion_env[@]}"
  app ingestion-worker "$server/docent-ingestion:$tag" 0.5 1Gi 1 1 none 0 \
    celery worker "${ingestion_env[@]}" APP=ingestion.broker CELERY_WORKER_CONCURRENCY=2 \
    CELERY_WORKER_LOGLEVEL=WARNING
  app chat "$server/docent-chat:$tag" 0.25 0.5Gi 0 1 internal 8000 \
    uvicorn chat.main:app "${common[@]}" ${llm_env[@]+"${llm_env[@]}"} INGESTION_URL=http://ingestion \
    LLM_MAX_TOKENS=1500 DAILY_QUESTION_LIMIT=200
  # Trust X-Forwarded-* from anyone: only safe because the gateway's ingress is internal.
  app gateway "$server/docent-gateway:$tag" 0.25 0.5Gi 0 1 internal 8000 \
    uvicorn gateway.main:app "${common[@]}" 'FORWARDED_ALLOW_IPS=*' INGESTION_URL=http://ingestion \
    CHAT_URL=http://chat MAX_REQUEST_MB=12 MAX_UPLOAD_MB=10 AUTH_MODE=entra ENTRA_TENANT_ID="$ENTRA_TENANT_ID" \
    ENTRA_API_CLIENT_ID="$API_APP_ID" ENTRA_SPA_CLIENT_ID="$SPA_APP_ID"
  # nginx's resolver ignores DNS search domains, so it needs the gateway's full internal name.
  local domain
  domain=$(az containerapp env show -g "$RG" -n "$ENV" --query properties.defaultDomain -o tsv)
  app web "$server/docent-web:$tag" 0.25 0.5Gi 0 1 external 8080 "" "" \
    GATEWAY_URL="http://gateway.internal.$domain"

  log "Deployed: https://$(az containerapp show -g "$RG" -n web --query properties.configuration.ingress.fqdn -o tsv)"
}

# --- pause / resume -------------------------------------------------------------------------
# RabbitMQ and the worker are the only apps that keep a replica running while nobody uses
# Docent. Pausing scales them to zero; uploads wait until resume. (PostgreSQL B1ms is free
# for the first 12 months, and Azure restarts a stopped server after 7 days anyway.)
pause() {
  log "Scale rabbitmq and ingestion-worker to zero"
  for name in ingestion-worker rabbitmq; do
    az containerapp update -g "$RG" -n "$name" --min-replicas 0 -o none
  done
}
resume() {
  log "Keep one rabbitmq and one ingestion-worker running"
  for name in rabbitmq ingestion-worker; do
    az containerapp update -g "$RG" -n "$name" --min-replicas 1 -o none
  done
}

case "${1:-all}" in
  guardrails) guardrails ;;
  infra) infra ;;
  entra) entra ;;
  apps) apps ;;
  pause) pause ;;
  resume) resume ;;
  all) guardrails; infra; entra; apps ;;
  *) echo "usage: $0 [all|guardrails|infra|entra|apps|pause|resume]" >&2; exit 2 ;;
esac
