"""Windows Win32 Job Object process-tree containment and sanitized subprocess execution."""

from __future__ import annotations

import asyncio
import ctypes
import os
import subprocess
import sys
import time
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path

_SECRET_ENV_SUBSTRINGS = ("SECRET", "TOKEN", "API_KEY", "PASSWORD", "CREDENTIAL", "PRIVATE_KEY")
_ALLOWED_ENV_KEYS = {
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "PATH",
    "OS",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "RUSTUP_HOME",
    "CARGO_HOME",
    "UV_CACHE_DIR",
    "LOCALAPPDATA",
    "APPDATA",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
}

# Win32 Job Object constants
_JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS = 9
_JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008
_JOB_OBJECT_LIMIT_JOB_MEMORY = 0x00000200
_JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
_CREATE_NO_WINDOW = 0x08000000


class _IO_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("ReadOperationCount", ctypes.c_ulonglong),
        ("WriteOperationCount", ctypes.c_ulonglong),
        ("OtherOperationCount", ctypes.c_ulonglong),
        ("ReadTransferCount", ctypes.c_ulonglong),
        ("WriteTransferCount", ctypes.c_ulonglong),
        ("OtherTransferCount", ctypes.c_ulonglong),
    ]


class _JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_longlong),
        ("PerJobUserTimeLimit", ctypes.c_longlong),
        ("LimitFlags", wintypes.DWORD),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", wintypes.DWORD),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", wintypes.DWORD),
        ("SchedulingClass", wintypes.DWORD),
    ]


class _JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ("IoInfo", _IO_COUNTERS),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


class Win32JobObject:
    """Wraps a Windows kernel Job Object configured with KILL_ON_JOB_CLOSE."""

    def __init__(
        self,
        *,
        max_memory_mb: int = 2048,
        max_active_processes: int = 16,
    ) -> None:
        self._handle: int | None = None
        if sys.platform != "win32":
            return

        kernel32 = ctypes.windll.kernel32
        kernel32.CreateJobObjectW.argtypes = [wintypes.LPVOID, wintypes.LPCWSTR]
        kernel32.CreateJobObjectW.restype = wintypes.HANDLE
        handle = kernel32.CreateJobObjectW(None, None)
        if not handle:
            raise OSError("CreateJobObjectW failed")

        info = _JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
        info.BasicLimitInformation.LimitFlags = (
            _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | _JOB_OBJECT_LIMIT_JOB_MEMORY
            | _JOB_OBJECT_LIMIT_ACTIVE_PROCESS
        )
        info.BasicLimitInformation.ActiveProcessLimit = max_active_processes
        info.JobMemoryLimit = max_memory_mb * 1024 * 1024

        kernel32.SetInformationJobObject.argtypes = [
            wintypes.HANDLE,
            ctypes.c_int,
            wintypes.LPVOID,
            wintypes.DWORD,
        ]
        kernel32.SetInformationJobObject.restype = wintypes.BOOL
        ok = kernel32.SetInformationJobObject(
            handle,
            _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
            ctypes.byref(info),
            ctypes.sizeof(info),
        )
        if not ok:
            kernel32.CloseHandle(handle)
            raise OSError("SetInformationJobObject failed")
        self._handle = int(handle)

    def assign_process(self, proc: subprocess.Popen[bytes]) -> None:
        if sys.platform != "win32" or self._handle is None:
            return
        kernel32 = ctypes.windll.kernel32
        kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        kernel32.AssignProcessToJobObject.restype = wintypes.BOOL
        proc_handle = int(proc._handle)  # type: ignore[attr-defined]
        ok = kernel32.AssignProcessToJobObject(self._handle, proc_handle)
        if not ok:
            raise OSError("AssignProcessToJobObject failed")

    def close(self) -> None:
        if sys.platform == "win32" and self._handle is not None:
            ctypes.windll.kernel32.CloseHandle(wintypes.HANDLE(self._handle))
            self._handle = None

    def __enter__(self) -> Win32JobObject:
        return self

    def __exit__(self, exc_type: object, exc: object, tb: object) -> None:
        self.close()


def build_sanitized_env(workspace_root: Path) -> dict[str, str]:
    """Construct a minimal subprocess environment stripped of all API keys and internal tokens."""
    clean: dict[str, str] = {}
    for key, val in os.environ.items():
        upper = key.upper()
        if any(secret_sub in upper for secret_sub in _SECRET_ENV_SUBSTRINGS):
            continue
        if upper in _ALLOWED_ENV_KEYS:
            clean[key] = val

    tmp_dir = workspace_root / ".agent-tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    clean["TEMP"] = str(tmp_dir)
    clean["TMP"] = str(tmp_dir)
    clean["PYTHONPATH"] = str(workspace_root)
    clean["PYTHONDONTWRITEBYTECODE"] = "1"
    clean["CI"] = "true"
    return clean


@dataclass
class ContainedProcessResult:
    exit_code: int
    stdout: str
    stderr: str
    duration_ms: int
    timed_out: bool


async def run_contained_process(
    argv: list[str],
    *,
    cwd: Path,
    timeout_seconds: float,
    max_output_chars: int = 16000,
) -> ContainedProcessResult:
    """Spawn an allowlisted command (`shell=False`) inside a Win32 Job Object.

    On timeout or asyncio task cancellation, closing the Job Object handle immediately
    terminates the entire child + grandchild process tree.
    """
    if not argv or not argv[0].strip():
        raise ValueError("argv must not be empty")

    env = build_sanitized_env(cwd)
    creationflags = _CREATE_NO_WINDOW if sys.platform == "win32" else 0
    started = time.perf_counter()
    job = Win32JobObject()

    proc: subprocess.Popen[bytes] | None = None
    try:
        proc = subprocess.Popen(
            argv,
            cwd=str(cwd),
            env=env,
            shell=False,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=creationflags,
        )
        job.assign_process(proc)

        try:
            stdout_b, stderr_b = await asyncio.wait_for(
                asyncio.to_thread(proc.communicate),
                timeout=timeout_seconds,
            )
            timed_out = False
            exit_code = int(proc.returncode or 0)
        except TimeoutError:
            timed_out = True
            job.close()
            stdout_b, stderr_b = b"", b"Process tree terminated after exceeding wall-clock timeout."
            exit_code = -1

        duration_ms = int((time.perf_counter() - started) * 1000)
        stdout_str = stdout_b.decode("utf-8", errors="replace")[:max_output_chars]
        stderr_str = stderr_b.decode("utf-8", errors="replace")[:max_output_chars]
        return ContainedProcessResult(
            exit_code=exit_code,
            stdout=stdout_str,
            stderr=stderr_str,
            duration_ms=duration_ms,
            timed_out=timed_out,
        )
    finally:
        # Closing the Win32 Job Object guarantees zero surviving child/grandchild processes
        job.close()
        if proc is not None and proc.poll() is None:
            try:
                proc.kill()
            except OSError:
                pass
