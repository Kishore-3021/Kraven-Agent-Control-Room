"""Strict NTFS path canonicalization and protected-path containment guard."""

from __future__ import annotations

import os
from pathlib import Path

_WINDOWS_RESERVED_DEVICES = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}

_BLOCKED_WRITE_EXTENSIONS = {
    ".exe",
    ".dll",
    ".sys",
    ".msi",
    ".bat",
    ".cmd",
    ".ps1",
    ".vbs",
    ".scr",
}


class PathViolationError(PermissionError):
    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.code = "SANDBOX_PATH_VIOLATION"


class WorkspacePathGuard:
    """Confines all file operations to a single canonical isolated workspace directory."""

    def __init__(self, workspace_root: str | Path) -> None:
        real_root = Path(os.path.realpath(str(workspace_root)))
        if not real_root.exists() or not real_root.is_dir():
            raise PathViolationError(f"Workspace root does not exist: {workspace_root}")
        self._root = real_root

    @property
    def root(self) -> Path:
        return self._root

    def resolve_read_path(self, raw_rel_path: str) -> Path:
        target = self._resolve_contained(raw_rel_path)
        self._check_not_secret_env(target)
        return target

    def resolve_write_path(self, raw_rel_path: str) -> Path:
        target = self._resolve_contained(raw_rel_path)
        self._check_not_secret_env(target)

        rel = target.relative_to(self._root)
        parts_lower = [p.lower() for p in rel.parts]
        if ".git" in parts_lower:
            raise PathViolationError(
                "Modifying .git internal files or hooks is strictly prohibited."
            )
        if target.suffix.lower() in _BLOCKED_WRITE_EXTENSIONS:
            raise PathViolationError(
                f"Writing executable/script extension '{target.suffix}' is blocked by policy."
            )
        return target

    def to_relative_posix(self, path: Path) -> str:
        return path.relative_to(self._root).as_posix()

    def _resolve_contained(self, raw_path: str) -> Path:
        cleaned = raw_path.strip()
        if not cleaned:
            return self._root
        if "\x00" in cleaned:
            raise PathViolationError("Path contains illegal null byte")
        if cleaned.startswith("\\\\") or cleaned.startswith("//"):
            raise PathViolationError("UNC network paths are prohibited")

        # Block NTFS Alternate Data Streams (e.g. file.txt:stream) and drive switches
        colon_idx = cleaned.find(":")
        if colon_idx != -1:
            raise PathViolationError(
                "Drive letters and NTFS Alternate Data Streams (':') are prohibited"
            )

        candidate_rel = Path(cleaned)
        if candidate_rel.is_absolute():
            raise PathViolationError("Absolute paths are prohibited; use workspace-relative paths")

        for part in candidate_rel.parts:
            stem = part.split(".")[0].upper()
            if stem in _WINDOWS_RESERVED_DEVICES:
                raise PathViolationError(f"Windows reserved device name '{part}' is prohibited")

        joined = self._root / candidate_rel
        # Resolve symlinks and NTFS directory junctions on both target and existing ancestors
        real_target = Path(os.path.realpath(str(joined)))
        if not real_target.is_relative_to(self._root):
            raise PathViolationError(f"Path '{raw_path}' escapes isolated workspace root")
        return real_target

    def _check_not_secret_env(self, target: Path) -> None:
        name = target.name.lower()
        if name == ".env" or (name.startswith(".env.") and name != ".env.example"):
            raise PathViolationError("Access to .env secret files is prohibited")
