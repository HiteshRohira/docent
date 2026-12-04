"""RabbitMQ wiring: the Celery app (jobs) and the topic exchange (events).

* A **job** says "someone please do this": the API enqueues `process_document` and
  exactly one worker picks it up.
* An **event** says "this happened": `document.updated` goes to a topic exchange and
  every interested service (today, the gateway) gets its own copy.
"""

import logging
from typing import Any

from celery import Celery
from kombu import Exchange

from .settings import get_settings

# The Azure SDKs log every HTTP request at INFO, which drowns out the worker's own logs.
logging.getLogger("azure").setLevel(logging.WARNING)

PROCESS_DOCUMENT_TASK = "ingestion.process_document"
EVENTS_EXCHANGE = Exchange("docent.events", type="topic", durable=True)

celery_app = Celery("docent-ingestion", broker=get_settings().rabbitmq_url)
celery_app.conf.update(
    task_default_queue="ingestion",
    task_serializer="json",
    accept_content=["json"],
    task_ignore_result=True,  # job state lives in Postgres, not in a result backend
    # Acknowledge a job only after it finishes, so a crashed worker's job is redelivered.
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,  # PDFs are slow: take one job at a time
    # A hung OCR call or pathological PDF can't hold a worker slot forever.
    task_soft_time_limit=900,
    task_time_limit=960,
    broker_connection_retry_on_startup=True,
    worker_hijack_root_logger=False,
    include=["ingestion.pipeline"],
)


def publish_event(routing_key: str, payload: dict[str, Any]) -> None:
    """Publish an event. Blocking: call from a thread when inside async code."""
    with celery_app.producer_or_acquire() as producer:
        producer.publish(
            payload,
            exchange=EVENTS_EXCHANGE,
            routing_key=routing_key,
            declare=[EVENTS_EXCHANGE],
            serializer="json",
            retry=True,
            retry_policy={"max_retries": 3, "interval_start": 0.2, "interval_step": 0.5},
        )


def document_event(owner_id: str, document: dict[str, Any]) -> dict[str, Any]:
    return {"type": "document.updated", "owner_id": owner_id, "document": document}
