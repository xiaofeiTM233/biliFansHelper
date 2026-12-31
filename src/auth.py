# src/auth.py
import secrets

from fastapi import Header, HTTPException, Request


def token_matches(candidate: str | None, token: str) -> bool:
    # 按字节做常量时间比较，既不泄露令牌前缀，也兼容含非 ASCII 字符的令牌
    if not candidate:
        return False
    return secrets.compare_digest(candidate.encode("utf-8"), token.encode("utf-8"))


async def require_token(
    request: Request, authorization: str | None = Header(default=None)
) -> None:
    # 令牌为空表示未启用鉴权，升级后原有部署不会突然被锁在面板外
    token: str = request.app.state.settings.access_token
    if not token:
        return
    if (
        authorization
        and authorization.startswith("Bearer ")
        and token_matches(authorization[len("Bearer ") :], token)
    ):
        return
    raise HTTPException(status_code=401, detail="未授权：访问令牌缺失或不正确")
