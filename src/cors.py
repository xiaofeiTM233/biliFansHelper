# src/cors.py
import re
from urllib.parse import urlsplit

from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
ALLOWED_HEADERS = "authorization, content-type"
# 回环来源上的页面只能来自用户本机，不可能是第三方站点；默认放行以兼容用 localhost 与 127.0.0.1 两种方式打开面板
LOOPBACK_ORIGIN = re.compile(r"^http://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$")


def origin_allowed(origin: str, configured: list[str]) -> bool:
    return origin in configured or LOOPBACK_ORIGIN.match(origin) is not None


def websocket_origin_allowed(
    origin: str | None, host: str | None, configured: list[str]
) -> bool:
    # 浏览器对 WebSocket 不做同源拦截，未启用令牌时任何站点都能连上来读到日志，握手阶段按 HTTP 同一口径自行校验来源
    # 无 Origin 的不是浏览器页面，与 HTTP 中间件一致直接放行；同源页面经局域网 IP 等非回环地址访问时不在白名单内，按 Host 判定
    if not origin:
        return True
    if urlsplit(origin).netloc == host:
        return True
    return origin_allowed(origin, configured)


class OriginAccessMiddleware:
    # 允许来源取自运行时设置而非构造参数，设置页改动后立即生效，不必重建中间件栈
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        origin = headers.get("origin")
        # 无 Origin 的请求不是跨域浏览器请求；未列入设置的来源一律不加放行头，让浏览器按同源策略拦截
        if not origin or not origin_allowed(
            origin, scope["app"].state.settings.allow_origins
        ):
            await self.app(scope, receive, send)
            return
        allow_headers = {
            "Access-Control-Allow-Origin": origin,
            "Vary": "Origin",
        }
        if scope["method"] == "OPTIONS" and "access-control-request-method" in headers:
            # 预检请求不携带鉴权头，不能进入路由层，否则会被鉴权依赖以 401 拦下
            preflight_headers = {
                **allow_headers,
                "Access-Control-Allow-Methods": ALLOWED_METHODS,
                "Access-Control-Allow-Headers": ALLOWED_HEADERS,
                "Access-Control-Max-Age": "600",
            }
            # 公网 HTTPS 页面访问本机服务端时，浏览器会额外要求私有网络授权，缺少该项实际请求仍被拦截
            if headers.get("access-control-request-private-network") == "true":
                preflight_headers["Access-Control-Allow-Private-Network"] = "true"
            await Response(status_code=204, headers=preflight_headers)(
                scope, receive, send
            )
            return

        async def send_with_origin(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message).update(allow_headers)
            await send(message)

        await self.app(scope, receive, send_with_origin)
