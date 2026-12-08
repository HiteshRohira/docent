"""Fan out service events from RabbitMQ to each signed-in browser.

Every gateway replica binds its own temporary queue to the `docent.events` topic
exchange, so each replica sees every event and forwards it to the users connected to it.
"""

import asyncio
import json
import logging
from collections import defaultdict
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import aio_pika
from aio_pika.abc import AbstractIncomingMessage, AbstractRobustConnection

log = logging.getLogger(__name__)

EXCHANGE = "docent.events"
QUEUE_SIZE = 256


class EventHub:
    def __init__(self, url: str) -> None:
        self.url = url
        self._subscribers: dict[str, set[asyncio.Queue[dict[str, Any]]]] = defaultdict(set)
        self._connection: AbstractRobustConnection | None = None
        self._task: asyncio.Task[None] | None = None

    async def start(self) -> None:
        self._task = asyncio.create_task(self._run(), name="event-hub")

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
        if self._connection:
            await self._connection.close()

    async def _run(self) -> None:
        delay = 1.0
        while True:
            try:
                # connect_robust reconnects and restores the queue after a broker restart;
                # this loop only covers the broker being down when the gateway starts.
                self._connection = await aio_pika.connect_robust(self.url)
                self._connection.reconnect_callbacks.add(self._on_reconnect)
                channel = await self._connection.channel()
                exchange = await channel.declare_exchange(
                    EXCHANGE, aio_pika.ExchangeType.TOPIC, durable=True
                )
                queue = await channel.declare_queue(exclusive=True, auto_delete=True)
                await queue.bind(exchange, routing_key="document.*")
                await queue.consume(self._on_message)
                log.info("Listening for events on %s", EXCHANGE)
                return
            except (aio_pika.exceptions.AMQPError, OSError) as exc:
                log.warning("Event broker unavailable (%s); retrying in %.0fs", exc, delay)
                await asyncio.sleep(delay)
                delay = min(delay * 2, 30.0)

    def _on_reconnect(self, *_: Any) -> None:
        # Events published while the broker was unreachable are gone; tell every browser
        # to refetch instead of trusting what it has.
        log.info("Event broker reconnected; asking clients to resync")
        for queues in list(self._subscribers.values()):
            for queue in list(queues):
                self._deliver(queue, {"type": "resync"})

    @staticmethod
    def _deliver(queue: asyncio.Queue[dict[str, Any]], event: dict[str, Any]) -> None:
        if queue.full():
            # A stalled browser shouldn't hold everyone back. It has missed events now,
            # so replace its backlog with one "refetch everything" event.
            while not queue.empty():
                queue.get_nowait()
            event = {"type": "resync"}
        queue.put_nowait(event)

    def subscriber_count(self, owner_id: str) -> int:
        return len(self._subscribers.get(owner_id, ()))

    async def _on_message(self, message: AbstractIncomingMessage) -> None:
        async with message.process():
            try:
                event = json.loads(message.body)
            except ValueError:
                log.warning("Dropping malformed event")
                return
            for queue in list(self._subscribers.get(event.get("owner_id", ""), ())):
                self._deliver(queue, event)

    @asynccontextmanager
    async def subscribe(self, owner_id: str) -> AsyncIterator[asyncio.Queue[dict[str, Any]]]:
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(QUEUE_SIZE)
        self._subscribers[owner_id].add(queue)
        try:
            yield queue
        finally:
            self._subscribers[owner_id].discard(queue)
            if not self._subscribers[owner_id]:
                del self._subscribers[owner_id]
