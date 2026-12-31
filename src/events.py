# src/events.py
import asyncio
from datetime import UTC, datetime


class EventBus:
    # 进程内发布订阅：调度器与日志缓冲在此发布事件，WS 端点订阅后推给面板

    def __init__(self, queue_size: int = 500):
        self._subs: set[asyncio.Queue] = set()
        self._queue_size = queue_size

    def subscribe(self) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=self._queue_size)
        self._subs.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue) -> None:
        self._subs.discard(queue)

    def publish(self, type_: str, **payload) -> None:
        # 发布不阻塞：每个订阅者各持有有界队列，满时丢弃最旧一条，慢连接不拖累调度器
        if not self._subs:
            return
        event = {
            "type": type_,
            "ts": datetime.now(UTC).isoformat(timespec="seconds"),
            **payload,
        }
        # 发布与消费都在事件循环内串行执行，腾出位置后 put 不会失败，无需捕获 QueueFull
        for queue in list(self._subs):
            if queue.full():
                queue.get_nowait()
            queue.put_nowait(event)


bus = EventBus()
