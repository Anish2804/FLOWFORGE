"""HTTP_REQUEST handler with SSRF protection.

Security boundary: the target host is resolved and every resolved address must be public
(not private, loopback, link-local, multicast, reserved or unspecified) unless the host is listed in
HTTP_ALLOWED_PRIVATE_HOSTS. Redirects are not followed. Known limitation: DNS could change between
our check and httpx's own resolution (DNS rebinding); see docs/DESIGN_DECISIONS.md.
"""

from __future__ import annotations

import ipaddress
import json
import socket
from typing import Any, Literal
from urllib.parse import urlsplit

import httpx
from pydantic import Field, field_validator

from app.core.config import get_settings
from app.models.enums import TaskType
from app.tasks.base import (
    HandlerConfig,
    HandlerOutput,
    PermanentTaskError,
    RetryableTaskError,
    TaskContext,
    TaskHandler,
)

_FORBIDDEN_HEADERS = {"host", "content-length", "transfer-encoding", "connection", "proxy-authorization"}


class HttpConfig(HandlerConfig):
    method: Literal["GET", "POST"] = "GET"
    url: str = Field(min_length=8, max_length=2000)
    headers: dict[str, str] = Field(default_factory=dict, max_length=20)
    json_body: dict[str, Any] | list[Any] | None = None
    connect_timeout: float = Field(default=5.0, gt=0, le=10)
    read_timeout: float = Field(default=10.0, gt=0, le=60)
    expected_status: list[int] = Field(default_factory=list, max_length=20)

    @field_validator("url")
    @classmethod
    def _http_url(cls, v: str) -> str:
        parts = urlsplit(v)
        if parts.scheme not in ("http", "https"):
            raise ValueError("url must use http or https")
        if not parts.hostname:
            raise ValueError("url must include a host")
        if parts.username or parts.password:
            raise ValueError("credentials in the url are not allowed; use headers")
        return v

    @field_validator("headers")
    @classmethod
    def _headers(cls, v: dict[str, str]) -> dict[str, str]:
        bad = [k for k in v if k.lower() in _FORBIDDEN_HEADERS]
        if bad:
            raise ValueError(f"headers not allowed: {bad}")
        return v


class HttpOutput(HandlerOutput):
    status_code: int
    elapsed_ms: int
    content_type: str | None
    body: Any


def _is_public(addr: str) -> bool:
    ip = ipaddress.ip_address(addr)
    return not (
        ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified
    )


def check_destination(url: str) -> None:
    host = (urlsplit(url).hostname or "").lower()
    if host in get_settings().allowed_private_hosts:
        return
    port = urlsplit(url).port or (443 if url.startswith("https") else 80)
    try:
        infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise RetryableTaskError(f"Could not resolve host '{host}'") from exc
    addresses = {info[4][0] for info in infos}
    blocked = sorted(a for a in addresses if not _is_public(a))
    if blocked:
        raise PermanentTaskError(f"Destination '{host}' resolves to a non-public address; request blocked")


class HttpRequestHandler(TaskHandler[HttpConfig]):
    task_type = TaskType.HTTP_REQUEST
    Config = HttpConfig
    Output = HttpOutput
    default_timeout_seconds = 30
    description = "Call an external HTTP endpoint (GET/POST) with timeouts and SSRF protection"

    def execute(self, config: HttpConfig, ctx: TaskContext) -> HttpOutput:
        check_destination(config.url)
        ctx.check_cancelled()
        limit = get_settings().http_max_response_bytes
        timeout = httpx.Timeout(config.read_timeout, connect=config.connect_timeout)
        headers = {"User-Agent": "FlowForge/1.0", **config.headers}
        try:
            with (
                httpx.Client(timeout=timeout, follow_redirects=False) as client,
                client.stream(
                    config.method,
                    config.url,
                    headers=headers,
                    json=config.json_body if config.method == "POST" else None,
                ) as resp,
            ):
                chunks: list[bytes] = []
                size = 0
                for chunk in resp.iter_bytes():
                    size += len(chunk)
                    if size > limit:
                        raise PermanentTaskError(f"Response exceeds {limit} bytes")
                    chunks.append(chunk)
                raw = b"".join(chunks)
                elapsed = int(resp.elapsed.total_seconds() * 1000)
        except httpx.TimeoutException as exc:
            raise RetryableTaskError(f"HTTP timeout: {type(exc).__name__}") from exc
        except httpx.TransportError as exc:
            raise RetryableTaskError(f"HTTP transport error: {type(exc).__name__}") from exc

        status = resp.status_code
        ok = status in config.expected_status if config.expected_status else 200 <= status < 300
        if not ok:
            msg = f"HTTP {config.method} returned status {status}"
            if status == 429 or status >= 500:
                raise RetryableTaskError(msg)
            raise PermanentTaskError(msg)
        ctype = resp.headers.get("content-type")
        body: Any
        if ctype and "json" in ctype:
            try:
                body = json.loads(raw) if raw else None
            except ValueError:
                body = raw[:2000].decode("utf-8", "replace")
        else:
            body = raw[:2000].decode("utf-8", "replace")
        return HttpOutput(status_code=status, elapsed_ms=elapsed, content_type=ctype, body=body)
