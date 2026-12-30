"""Deterministic, sandboxed domain specialist tools built on Python 3.13 stdlib."""

from __future__ import annotations

import csv
import ipaddress
import json
import re
import socket
import sqlite3
import statistics
import tomllib
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from app.tools.path_guard import WorkspacePathGuard

_SKIP_DIRS = {".git", ".agent-tmp", "__pycache__", "node_modules", "target", ".venv", "dist"}

_SECURITY_RULES: list[tuple[str, str, re.Pattern[str]]] = [
    (
        "SEC-SECRET",
        "Potential hardcoded credential or API key",
        re.compile(
            r"(AIza[0-9A-Za-z\-_]{35}|sk-[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)"
        ),
    ),
    (
        "SEC-SQLI",
        "Potential SQL string interpolation / concatenation",
        re.compile(
            r"""(f["']\s*(?:SELECT|INSERT|UPDATE|DELETE)\b.*\{|["']\s*(?:SELECT|INSERT|UPDATE|DELETE)\b.*["']\s*\+)""",
            re.IGNORECASE,
        ),
    ),
    (
        "SEC-CMDI",
        "Unrestricted shell command execution sink",
        re.compile(r"(subprocess\.\w+\([^)]*shell\s*=\s*True|os\.system\s*\()"),
    ),
    (
        "SEC-DESER",
        "Unsafe dynamic code execution or deserialization",
        re.compile(r"(\beval\s*\(|\bexec\s*\(|pickle\.loads?\s*\(|yaml\.load\s*\([^)]*\))"),
    ),
]


def _iter_safe_files(
    guard: WorkspacePathGuard,
    rel_path: str,
    suffixes: set[str] | None = None,
    max_files: int = 250,
) -> list[Path]:
    target = guard.resolve_read_path(rel_path)
    if target.is_file():
        return [target]
    if not target.exists():
        return []
    collected: list[Path] = []
    for p in target.rglob("*"):
        if any(part in _SKIP_DIRS for part in p.parts):
            continue
        if not p.is_file() or p.stat().st_size > 512 * 1024:
            continue
        name_low = p.name.lower()
        if name_low == ".env" or (name_low.startswith(".env.") and name_low != ".env.example"):
            continue
        if suffixes is not None and p.suffix.lower() not in suffixes:
            continue
        collected.append(p)
        if len(collected) >= max_files:
            break
    return collected


def scan_security_patterns(guard: WorkspacePathGuard, rel_path: str = ".") -> str:
    """Scans workspace code/config files for OWASP injection, secret, and unsafe execution sinks."""
    code_exts = {".py", ".rs", ".ts", ".tsx", ".js", ".jsx", ".toml", ".yaml", ".yml", ".json"}
    files = _iter_safe_files(guard, rel_path, suffixes=code_exts)
    findings: list[str] = []

    for f in files:
        rel = guard.to_relative_posix(f)
        try:
            lines = f.read_text(encoding="utf-8", errors="ignore").splitlines()
        except OSError:
            continue
        for line_no, line in enumerate(lines, start=1):
            for rule_id, desc, pattern in _SECURITY_RULES:
                if rule_id == "SEC-DESER" and "SafeLoader" in line:
                    continue
                if pattern.search(line):
                    findings.append(f"[{rule_id}] {rel}:{line_no} — {desc}: {line.strip()[:150]}")
                    if len(findings) >= 80:
                        return (
                            f"Scanned {len(files)} file(s); {len(findings)}+ hits (truncated):\n"
                            + "\n".join(findings)
                        )

    if not findings:
        return f"Scanned {len(files)} file(s) in '{rel_path}': 0 static security pattern hits."
    return f"Scanned {len(files)} file(s); found {len(findings)} potential issue(s):\n" + "\n".join(
        findings
    )


def inspect_dependencies(guard: WorkspacePathGuard, rel_path: str = ".") -> str:
    """Audits Cargo.toml, pyproject.toml, package.json, and .env.example manifests."""
    base = guard.resolve_read_path(rel_path)
    search_root = base if base.is_dir() else base.parent
    reports: list[str] = []

    for p in search_root.rglob("*"):
        if any(part in _SKIP_DIRS for part in p.parts) or not p.is_file():
            continue
        rel = guard.to_relative_posix(p)
        if p.name == "Cargo.toml":
            try:
                data = tomllib.loads(p.read_text(encoding="utf-8"))
                deps = data.get("dependencies", {})
                wildcards = [k for k, v in deps.items() if v == "*"]
                lock_exists = (p.parent / "Cargo.lock").exists()
                reports.append(
                    f"[Rust] {rel}: {len(deps)} dependencies, lockfile={lock_exists}, "
                    f"wildcard_unpinned={wildcards or 'none'}"
                )
            except Exception as exc:
                reports.append(f"[Rust] {rel}: TOML parse error: {exc}")
        elif p.name == "pyproject.toml":
            try:
                data = tomllib.loads(p.read_text(encoding="utf-8"))
                deps = (data.get("project") or {}).get("dependencies") or []
                unpinned = [d for d in deps if not any(op in d for op in (">=", "==", "~="))]
                lock_exists = (p.parent / "uv.lock").exists()
                reports.append(
                    f"[Python] {rel}: {len(deps)} dependencies, uv.lock={lock_exists}, "
                    f"unconstrained={unpinned or 'none'}"
                )
            except Exception as exc:
                reports.append(f"[Python] {rel}: TOML parse error: {exc}")
        elif p.name == "package.json":
            try:
                data = json.loads(p.read_text(encoding="utf-8"))
                deps = data.get("dependencies") or {}
                dev_deps = data.get("devDependencies") or {}
                wildcards = [
                    k for k, v in {**deps, **dev_deps}.items() if v in {"*", "latest"}
                ]
                lock_exists = (p.parent / "package-lock.json").exists()
                reports.append(
                    f"[Node] {rel}: {len(deps)} prod / {len(dev_deps)} dev deps, "
                    f"package-lock={lock_exists}, unpinned_latest={wildcards or 'none'}"
                )
            except Exception as exc:
                reports.append(f"[Node] {rel}: JSON parse error: {exc}")
        elif p.name == ".env.example":
            populated_keys: list[str] = []
            for raw_line in p.read_text(encoding="utf-8", errors="ignore").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                is_sensitive = any(
                    s in k.upper() for s in ("KEY", "SECRET", "TOKEN", "PASSWORD")
                )
                if is_sensitive and v.strip():
                    populated_keys.append(k.strip())
            reports.append(
                f"[EnvTemplate] {rel}: non-empty sensitive defaults={populated_keys or 'none'}"
            )

    return "\n".join(reports) if reports else f"No dependency manifests found under '{rel_path}'."


def audit_ui_accessibility(guard: WorkspacePathGuard, rel_path: str = ".") -> str:
    """Static WCAG / ARIA / design-token audit across JSX, TSX, HTML, and CSS files."""
    files = _iter_safe_files(guard, rel_path, suffixes={".tsx", ".jsx", ".html", ".css"})
    issues: list[str] = []
    tokens: set[str] = set()

    img_re = re.compile(r"<img\b(?![^>]*\balt=)[^>]*>", re.IGNORECASE)
    clickable_div_re = re.compile(
        r"<(?:div|span)\b(?=[^>]*\bonClick=)(?![^>]*\brole=)[^>]*>", re.IGNORECASE
    )
    css_var_re = re.compile(r"(--[a-zA-Z0-9\-_]+)\s*:\s*([^;]+);")

    for f in files:
        rel = guard.to_relative_posix(f)
        text = f.read_text(encoding="utf-8", errors="ignore")
        if f.suffix.lower() == ".css":
            for m in css_var_re.finditer(text):
                tokens.add(f"{m.group(1)}: {m.group(2).strip()}")
            continue

        for m in img_re.finditer(text):
            line_no = text.count("\n", 0, m.start()) + 1
            issues.append(f"[A11Y-IMG-ALT] {rel}:{line_no} — <img> missing alt attribute")
        for m in clickable_div_re.finditer(text):
            line_no = text.count("\n", 0, m.start()) + 1
            issues.append(
                f"[A11Y-INTERACTIVE-DIV] {rel}:{line_no} — "
                "clickable <div>/<span> missing semantic role/button"
            )

    summary_lines = [f"Audited {len(files)} UI/style file(s) under '{rel_path}'."]
    if tokens:
        sorted_tokens = sorted(tokens)[:30]
        summary_lines.append(f"Design Tokens ({len(tokens)} found): " + ", ".join(sorted_tokens))
    if issues:
        summary_lines.append(f"Accessibility Warnings ({len(issues)}):")
        summary_lines.extend(issues[:50])
    else:
        summary_lines.append("Accessibility Warnings: 0 static markup defects detected.")
    return "\n".join(summary_lines)


def validate_schema_contract(guard: WorkspacePathGuard, rel_path: str) -> str:
    """Validates JSON, OpenAPI, JSON Schema, or TOML contract files for structural integrity."""
    target = guard.resolve_read_path(rel_path)
    if not target.exists() or not target.is_file():
        return f"Contract file not found: {rel_path}"

    rel = guard.to_relative_posix(target)
    raw = target.read_text(encoding="utf-8")
    if target.suffix.lower() == ".toml":
        parsed = tomllib.loads(raw)
        return f"[VALID TOML] {rel}: top-level keys={list(parsed.keys())}"

    parsed_json = json.loads(raw)
    if not isinstance(parsed_json, dict):
        root_type = type(parsed_json).__name__
        return f"[VALID JSON] {rel}: root type={root_type}, items={len(parsed_json)}"

    if "openapi" in parsed_json:
        paths = parsed_json.get("paths") or {}
        return (
            f"[VALID OPENAPI {parsed_json['openapi']}] {rel}: "
            f"{len(paths)} endpoint path(s) defined."
        )
    if "$schema" in parsed_json or "properties" in parsed_json:
        props = parsed_json.get("properties") or {}
        req = parsed_json.get("required") or []
        return (
            f"[VALID JSON SCHEMA] {rel}: {len(props)} properties, required={req}"
        )
    return f"[VALID JSON OBJECT] {rel}: top-level keys={list(parsed_json.keys())[:25]}"


def profile_dataset(
    guard: WorkspacePathGuard,
    rel_path: str,
    sql_query: str | None = None,
) -> str:
    """Deterministically profiles CSV, JSON, JSONL, or read-only SQLite datasets."""
    target = guard.resolve_read_path(rel_path)
    if not target.exists() or not target.is_file():
        return f"Dataset file not found: {rel_path}"

    suffix = target.suffix.lower()
    if suffix in {".db", ".sqlite", ".sqlite3"}:
        return _profile_sqlite(target, sql_query)
    if suffix == ".csv":
        with target.open("r", encoding="utf-8", errors="replace", newline="") as fh:
            rows = list(csv.DictReader(fh))
        return _summarize_records(guard.to_relative_posix(target), rows)
    if suffix == ".jsonl":
        rows = [
            json.loads(line)
            for line in target.read_text(encoding="utf-8", errors="replace").splitlines()
            if line.strip()
        ]
        dict_rows = [r for r in rows if isinstance(r, dict)]
        return _summarize_records(guard.to_relative_posix(target), dict_rows)
    if suffix == ".json":
        payload = json.loads(target.read_text(encoding="utf-8", errors="replace"))
        if isinstance(payload, list):
            dict_rows = [r for r in payload if isinstance(r, dict)]
            return _summarize_records(guard.to_relative_posix(target), dict_rows)
        if isinstance(payload, dict):
            for k, v in payload.items():
                if isinstance(v, list) and v and isinstance(v[0], dict):
                    return _summarize_records(f"{guard.to_relative_posix(target)}[{k}]", v)
            return f"JSON object '{guard.to_relative_posix(target)}' keys: {list(payload.keys())}"

    return f"Unsupported dataset extension '{suffix}'. Supported: .csv, .json, .jsonl, .db, .sqlite"


def _profile_sqlite(db_path: Path, sql_query: str | None) -> str:
    uri = f"file:{db_path.as_posix()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=5.0)
    try:
        conn.execute("PRAGMA query_only = ON")
        if sql_query and sql_query.strip():
            cleaned = sql_query.strip()
            if not cleaned.upper().startswith(("SELECT", "WITH")):
                return "Blocked SQL query: only read-only SELECT/WITH queries are permitted."
            cur = conn.execute(cleaned)
            cols = [d[0] for d in (cur.description or [])]
            fetched = cur.fetchmany(50)
            records = [dict(zip(cols, row, strict=False)) for row in fetched]
            return json.dumps(
                {"columns": cols, "rows_returned": len(records), "rows": records},
                indent=2,
            )

        tables = [
            r[0]
            for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
            ).fetchall()
        ]
        lines = [f"SQLite Database '{db_path.name}' ({len(tables)} tables):"]
        for tbl in tables[:30]:
            safe_tbl = tbl.replace('"', '""')
            cnt = conn.execute(f'SELECT COUNT(*) FROM "{safe_tbl}"').fetchone()[0]
            lines.append(f"  - {tbl}: {cnt} row(s)")
        return "\n".join(lines)
    finally:
        conn.close()


def _summarize_records(label: str, rows: list[dict[str, Any]]) -> str:
    total_rows = len(rows)
    if total_rows == 0:
        return f"Dataset '{label}': 0 rows."

    columns: list[str] = []
    for r in rows[:50]:
        for k in r:
            if k not in columns:
                columns.append(k)

    summary: dict[str, Any] = {"dataset": label, "row_count": total_rows, "columns": {}}
    for col in columns[:25]:
        nulls = 0
        nums: list[float] = []
        distinct_samples: set[str] = set()
        for r in rows:
            val = r.get(col)
            if val is None or (isinstance(val, str) and val.strip() == ""):
                nulls += 1
                continue
            if isinstance(val, bool):
                distinct_samples.add(str(val))
            elif isinstance(val, (int, float)):
                nums.append(float(val))
            elif isinstance(val, str):
                try:
                    nums.append(float(val))
                except ValueError:
                    if len(distinct_samples) < 8:
                        distinct_samples.add(val[:40])

        col_info: dict[str, Any] = {"null_count": nulls}
        if nums and len(nums) >= (total_rows - nulls) * 0.8:
            col_info["type"] = "numeric"
            col_info["count"] = len(nums)
            col_info["min"] = round(min(nums), 4)
            col_info["max"] = round(max(nums), 4)
            col_info["mean"] = round(statistics.fmean(nums), 4)
            col_info["median"] = round(statistics.median(nums), 4)
            col_info["stdev"] = round(statistics.stdev(nums), 4) if len(nums) > 1 else 0.0
        else:
            col_info["type"] = "categorical_or_text"
            col_info["sample_values"] = sorted(distinct_samples)[:6]
        summary["columns"][col] = col_info

    return json.dumps(summary, indent=2)


class _PlainTextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self.chunks: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        _ = attrs
        if tag.lower() in {"script", "style", "noscript", "svg"}:
            self._skip_depth += 1

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() in {"script", "style", "noscript", "svg"} and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            cleaned = " ".join(data.split())
            if cleaned:
                self.chunks.append(cleaned)


def validate_public_https_url(url: str) -> str:
    parsed = urlparse(url.strip())
    if parsed.scheme.lower() != "https":
        raise ValueError("Only https:// public documentation URLs are permitted.")
    host = parsed.hostname
    if not host:
        raise ValueError("URL hostname is missing.")
    if host.lower() in {"localhost", "metadata.google.internal"} or host.endswith(".local"):
        raise ValueError(f"Internal/local hostname '{host}' is blocked.")

    infos = socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)
    for info in infos:
        ip_str = info[4][0]
        ip_obj = ipaddress.ip_address(ip_str)
        if not ip_obj.is_global:
            raise ValueError(
                f"SSRF protection blocked non-public IP address '{ip_str}' for host '{host}'."
            )
    return url.strip()


async def fetch_public_doc(
    url: str,
    privacy_level: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[str, str]:
    """Fetches read-only public documentation over HTTPS; hard-blocked under restricted_local."""
    if privacy_level == "restricted_local":
        return (
            "blocked",
            "[PRIVACY GATE BLOCKED] fetch_public_doc is strictly prohibited when "
            "privacy_level='restricted_local'. Use local workspace files only.",
        )

    try:
        safe_url = validate_public_https_url(url) if transport is None else url.strip()
        if urlparse(safe_url).scheme.lower() != "https":
            return ("blocked", "Only https:// URLs are permitted by fetch_public_doc.")
    except Exception as exc:
        return ("blocked", f"[URL BLOCKED] {exc}")

    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(12.0, connect=5.0),
            follow_redirects=False,
            transport=transport,
            headers={"User-Agent": "KRAVEN-TechnicalResearcher/1.0 (Read-Only)"},
        ) as client:
            resp = await client.get(safe_url)
            resp.raise_for_status()
            ctype = resp.headers.get("content-type", "").lower()
            raw = resp.text[:96_000]
            if "html" in ctype or "<html" in raw[:500].lower():
                parser = _PlainTextExtractor()
                parser.feed(raw)
                extracted = "\n".join(parser.chunks)[:12_000]
            else:
                extracted = raw[:12_000]
            return ("succeeded", f"[Fetched {safe_url}]\n{extracted}")
    except Exception as exc:
        return ("failed", f"Failed fetching '{url}': {exc}")
