"""Domain errors mapped to a consistent API error envelope:
{"error": {"code": "...", "message": "...", "details": ...}}
"""

from __future__ import annotations

from typing import Any


class FlowForgeError(Exception):
    status_code = 400
    code = "bad_request"

    def __init__(self, message: str, details: Any = None) -> None:
        super().__init__(message)
        self.message = message
        self.details = details


class NotFoundError(FlowForgeError):
    status_code = 404
    code = "not_found"


class ConflictError(FlowForgeError):
    status_code = 409
    code = "conflict"


class ValidationFailedError(FlowForgeError):
    status_code = 422
    code = "validation_failed"
