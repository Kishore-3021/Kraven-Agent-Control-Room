"""Controlled memory formatting adapter for agent execution prompts."""

from __future__ import annotations

from app.contracts.execution import MemoryContextItem


def format_memory_context_block(items: list[MemoryContextItem]) -> str:
    if not items:
        return "No persisted project or private memory entries for this task."

    shared = [m for m in items if m.scope == "project_shared"]
    private = [m for m in items if m.scope == "agent_private"]

    sections: list[str] = []
    if shared:
        lines = [f"- [{m.category}] {m.title}: {m.content}" for m in shared]
        sections.append("Shared Project Memory (Operator-Approved):\n" + "\n".join(lines))
    if private:
        lines = [f"- [{m.category}] {m.title}: {m.content}" for m in private]
        sections.append("Role-Private Working Memory:\n" + "\n".join(lines))
    return "\n\n".join(sections)
