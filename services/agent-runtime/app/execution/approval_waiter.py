"""Human-in-the-loop approval suspension and single-use SHA-256 verification."""

from __future__ import annotations

import asyncio
import hmac
from dataclasses import dataclass


@dataclass
class ApprovalResolution:
    approval_id: str
    approved: bool
    note: str | None


class ApprovalCoordinator:
    """Suspends waiting attempt coroutines until the operator approves or rejects."""

    def __init__(self) -> None:
        self._waiters: dict[tuple[str, str], tuple[str, asyncio.Future[ApprovalResolution]]] = {}

    def register_waiter(
        self,
        *,
        attempt_id: str,
        approval_id: str,
        expected_sha256: str,
    ) -> asyncio.Future[ApprovalResolution]:
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[ApprovalResolution] = loop.create_future()
        self._waiters[(attempt_id, approval_id)] = (expected_sha256, fut)
        return fut

    def deliver_decision(
        self,
        *,
        attempt_id: str,
        approval_id: str,
        decision: str,
        action_sha256: str,
        note: str | None = None,
    ) -> bool:
        entry = self._waiters.pop((attempt_id, approval_id), None)
        if entry is None:
            return False
        expected_sha, fut = entry
        if fut.done():
            return False

        # Verify cryptographic action binding to block argument tampering
        if not hmac.compare_digest(expected_sha, action_sha256):
            fut.set_result(
                ApprovalResolution(
                    approval_id=approval_id,
                    approved=False,
                    note="Action SHA-256 mismatch rejected by runtime integrity guard",
                )
            )
            return True

        fut.set_result(
            ApprovalResolution(
                approval_id=approval_id,
                approved=(decision == "approved"),
                note=note,
            )
        )
        return True

    def cancel_for_attempt(self, attempt_id: str) -> None:
        keys = [k for k in self._waiters if k[0] == attempt_id]
        for key in keys:
            _, fut = self._waiters.pop(key)
            if not fut.done():
                fut.cancel()
