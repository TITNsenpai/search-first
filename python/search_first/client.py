"""
Zero-dependency Python client and persistent MCP stdio transport for `search-first`.
Requires Python >= 3.9 and Node.js >= 18 on PATH (zero third-party pip packages).
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple, Union

SEARCH_FIRST_SDK_VERSION = "16.5.0"

_ADAPTER_SKILL_SUBDIRS: Tuple[Tuple[str, ...], ...] = (
    (".gemini", "config", "skills", "search-first"),
    (".claude", "skills", "search-first"),
    (".cursor", "skills", "search-first"),
    (".agents", "skills", "search-first"),
    (".muse", "skills", "search-first"),
    (".codeium", "windsurf", "skills", "search-first"),
    (".gemini", "skills", "search-first"),
    (".trae", "skills", "search-first"),
    (".continue", "skills", "search-first"),
    (".junie", "skills", "search-first"),
    (".openhands", "skills", "search-first"),
    (".aider-desk", "skills", "search-first"),
    (".openclaw", "skills", "search-first"),
)


class SearchFirstError(RuntimeError):
    """Raised when a `search-first` CLI or MCP invocation fails."""

    def __init__(
        self,
        message: str,
        *,
        returncode: Optional[int] = None,
        stdout: str = "",
        stderr: str = "",
        command: Optional[Sequence[str]] = None,
    ) -> None:
        super().__init__(message)
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr
        self.command = list(command) if command is not None else []


@dataclass(frozen=True)
class CompletedRun:
    """Result of an observed command executed through `search-first run`."""

    returncode: int
    stdout: str
    stderr: str


def _resolve_node_bin(node_bin: Optional[str] = None) -> str:
    candidate = node_bin or os.environ.get("SEARCH_FIRST_NODE") or shutil.which("node")
    if not candidate:
        raise SearchFirstError("Node.js (>=18) executable was not found on PATH.")
    return candidate


def _effective_home(home_dir: Optional[Union[str, Path]] = None) -> Path:
    if home_dir is not None:
        return Path(home_dir).resolve()
    env_home = os.environ.get("SEARCH_FIRST_HOME")
    if env_home:
        return Path(env_home).resolve()
    return Path.home().resolve()


def _candidate_bundle_roots(
    home: Path,
    cwd: Optional[Union[str, Path]] = None,
) -> List[Path]:
    roots: List[Path] = []
    seen: set[str] = set()

    def _add(p: Path) -> None:
        key = str(p).lower() if os.name == "nt" else str(p)
        if key not in seen:
            seen.add(key)
            roots.append(p)

    for parts in _ADAPTER_SKILL_SUBDIRS:
        _add(home.joinpath(*parts))

    manifest_path = home / ".search-first-install.json"
    if manifest_path.is_file():
        try:
            man = json.loads(manifest_path.read_text(encoding="utf-8"))
            for ag in man.get("installedAgents") or ():
                sd = ag.get("skillsDir") if isinstance(ag, dict) else None
                if isinstance(sd, str) and sd.strip():
                    _add(Path(sd).expanduser().resolve() / "search-first")
        except Exception:
            pass

    env_dirs = os.environ.get("SEARCH_FIRST_SKILLS_DIR", "").strip()
    if env_dirs:
        sep_chars = [";", ","] if os.name == "nt" else [":", ";", ","]
        buf = [env_dirs]
        for sc in sep_chars:
            buf = [part for chunk in buf for part in chunk.split(sc)]
        for raw_d in buf:
            if raw_d.strip():
                _add(Path(raw_d.strip()).expanduser().resolve() / "search-first")

    if cwd is not None:
        _add(Path(cwd).resolve() / ".agents" / "skills" / "search-first")

    return roots


def resolve_cli_runner(
    *,
    cli_path: Optional[Union[str, Path]] = None,
    home_dir: Optional[Union[str, Path]] = None,
    cwd: Optional[Union[str, Path]] = None,
    node_bin: Optional[str] = None,
) -> List[str]:
    """
    Resolves the command prefix used to invoke `search-first` deterministically:
      1. Explicit `cli_path` or `SEARCH_FIRST_BIN` environment variable
      2. Sibling repository checkout (`../../bin/search-first.mjs`)
      3. Installed adapter bundle (known harnesses, custom manifest adapters, or `<cwd>/.agents/skills/search-first`)
      4. Standalone launcher (`~/.local/bin/search-first[.cmd]`) or `search-first` on PATH
    """
    explicit = cli_path or os.environ.get("SEARCH_FIRST_BIN")
    if explicit:
        p = Path(explicit).expanduser().resolve()
        if not p.exists():
            raise SearchFirstError(f"Configured search-first entrypoint does not exist: {p}")
        if p.suffix.lower() in (".mjs", ".js", ".cjs"):
            return [_resolve_node_bin(node_bin), str(p)]
        return [str(p)]

    repo_cli = Path(__file__).resolve().parents[2] / "bin" / "search-first.mjs"
    if repo_cli.is_file():
        return [_resolve_node_bin(node_bin), str(repo_cli)]

    home = _effective_home(home_dir)
    for bundle_root in _candidate_bundle_roots(home, cwd):
        bundled_cli = bundle_root / "bin" / "search-first.mjs"
        if bundled_cli.is_file():
            return [_resolve_node_bin(node_bin), str(bundled_cli)]

    launcher_name = "search-first.cmd" if os.name == "nt" else "search-first"
    local_launcher = home / ".local" / "bin" / launcher_name
    if local_launcher.is_file():
        return [str(local_launcher)]

    which_sf = shutil.which("search-first")
    if which_sf:
        return [which_sf]

    raise SearchFirstError(
        "Could not locate `search-first`. Run `npx search-first-agent up` or pass `cli_path=`."
    )


def resolve_mcp_entry(
    *,
    mcp_entry_path: Optional[Union[str, Path]] = None,
    home_dir: Optional[Union[str, Path]] = None,
    cwd: Optional[Union[str, Path]] = None,
) -> Path:
    """Resolves `mcp_entry.mjs` from an explicit path, source checkout, or installed adapter."""
    explicit = mcp_entry_path or os.environ.get("SEARCH_FIRST_MCP_ENTRY")
    if explicit:
        p = Path(explicit).expanduser().resolve()
        if not p.is_file():
            raise SearchFirstError(f"Configured mcp_entry.mjs does not exist: {p}")
        return p

    repo_mcp = Path(__file__).resolve().parents[2] / "src" / "mcp_entry.mjs"
    if repo_mcp.is_file():
        return repo_mcp

    home = _effective_home(home_dir)
    for bundle_root in _candidate_bundle_roots(home, cwd):
        bundled = bundle_root / "engine" / "mcp_entry.mjs"
        if bundled.is_file():
            return bundled

    raise SearchFirstError(
        "Could not locate `mcp_entry.mjs`. Run `npx search-first-agent up` or pass `mcp_entry_path=`."
    )


class SearchFirstClient:
    """
    Deterministic Python wrapper around the `search-first` CLI.
    Never reasons or mutates user skills silently; preserves exact exit-code semantics.
    """

    def __init__(
        self,
        *,
        cwd: Optional[Union[str, Path]] = None,
        home_dir: Optional[Union[str, Path]] = None,
        data_dir: Optional[Union[str, Path]] = None,
        cli_path: Optional[Union[str, Path]] = None,
        node_bin: Optional[str] = None,
        timeout: float = 30.0,
    ) -> None:
        self.cwd = Path(cwd).resolve() if cwd is not None else Path.cwd().resolve()
        self.home_dir = Path(home_dir).resolve() if home_dir is not None else None
        self.data_dir = Path(data_dir).resolve() if data_dir is not None else None
        self.runner = resolve_cli_runner(
            cli_path=cli_path,
            home_dir=self.home_dir,
            cwd=self.cwd,
            node_bin=node_bin,
        )
        self.timeout = timeout

    def _build_env(self) -> Dict[str, str]:
        env = dict(os.environ)
        if self.home_dir is not None:
            home_str = str(self.home_dir)
            env["SEARCH_FIRST_HOME"] = home_str
            if os.name != "nt":
                env["HOME"] = home_str
        if self.data_dir is not None:
            env["SEARCH_FIRST_DATA_DIR"] = str(self.data_dir)
        return env

    def invoke(
        self,
        args: Sequence[str],
        *,
        allowed_exit_codes: Sequence[int] = (0,),
        timeout: Optional[float] = None,
    ) -> CompletedRun:
        full_cmd = [*self.runner]
        if args:
            full_cmd.append(args[0])
            if self.data_dir is not None and args[0] not in ("--help", "-h", "--version", "-v"):
                full_cmd.extend(["--data-dir", str(self.data_dir)])
            full_cmd.extend(args[1:])
        proc = subprocess.run(
            full_cmd,
            cwd=str(self.cwd),
            env=self._build_env(),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout if timeout is not None else self.timeout,
        )
        if allowed_exit_codes and proc.returncode not in allowed_exit_codes:
            detail = (proc.stderr or proc.stdout).strip()
            raise SearchFirstError(
                f"search-first {' '.join(args[:2])} exited with code {proc.returncode}: {detail}",
                returncode=proc.returncode,
                stdout=proc.stdout,
                stderr=proc.stderr,
                command=full_cmd,
            )
        return CompletedRun(returncode=proc.returncode, stdout=proc.stdout, stderr=proc.stderr)

    def search(
        self,
        query: str = "",
        *,
        roles: Optional[Sequence[str]] = None,
        lean: bool = True,
        mode: str = "auto",
        kind: str = "all",
        limit: int = 3,
        session_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        cmd: List[str] = ["search"]
        if query:
            cmd.append(query)
        for r in roles or ():
            cmd.extend(["--role", r])
        if lean:
            cmd.append("--lean")
        cmd.extend(["--mode", mode, "--kind", kind, "--limit", str(limit)])
        if session_id:
            cmd.extend(["--session", session_id])
        res = self.invoke(cmd)
        return json.loads(res.stdout)

    def scout(
        self,
        roles: Sequence[str],
        *,
        lean: bool = True,
        limit: int = 3,
        session_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        return self.search("", roles=roles, lean=lean, mode="scout", limit=limit, session_id=session_id)

    def read(
        self,
        skill_ids: Union[str, Sequence[str]],
        *,
        section: str = "auto",
        query: Optional[str] = None,
        budget: Optional[int] = None,
        known_key: Optional[str] = None,
        offset: Optional[int] = None,
        session_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        ids = [skill_ids] if isinstance(skill_ids, str) else list(skill_ids)
        if not ids:
            raise ValueError("skill_ids must not be empty")
        cmd: List[str] = ["read", *ids, "--section", section, "--json"]
        if query:
            cmd.extend(["--query", query])
        if budget is not None:
            cmd.extend(["--budget", str(budget)])
        if known_key:
            cmd.extend(["--known-key", known_key])
        if offset is not None:
            cmd.extend(["--offset", str(offset)])
        if session_id:
            cmd.extend(["--session", session_id])
        res = self.invoke(cmd)
        return json.loads(res.stdout)

    def run_command(
        self,
        argv: Sequence[str],
        *,
        session_id: Optional[str] = None,
        timeout: Optional[float] = None,
    ) -> CompletedRun:
        if not argv:
            raise ValueError("argv must contain at least a program name")
        cmd: List[str] = ["run", "--cwd", str(self.cwd)]
        if session_id:
            cmd.extend(["--session", session_id])
        cmd.append("--")
        cmd.extend(argv)
        return self.invoke(cmd, allowed_exit_codes=(), timeout=timeout)

    def verify_evidence(
        self,
        *,
        session_id: Optional[str] = None,
        required_skills: Optional[Sequence[str]] = None,
        required_commands: Optional[Sequence[str]] = None,
        required_red_green: Optional[Sequence[str]] = None,
        skills: Optional[Sequence[str]] = None,
        attestations: Optional[Mapping[str, str]] = None,
        git_files: bool = False,
    ) -> Dict[str, Any]:
        cmd: List[str] = ["verify-evidence", "--receipt", "--cwd", str(self.cwd)]
        if session_id:
            cmd.extend(["--session", session_id])
        if git_files:
            cmd.append("--git-files")
        for sk in required_skills or ():
            cmd.extend(["--require-skill", sk])
        for rc in required_commands or ():
            cmd.extend(["--require-command", rc])
        for rg in required_red_green or ():
            cmd.extend(["--require-red-green", rg])
        if skills:
            cmd.extend(["--skills", ",".join(skills)])
        for k, v in (attestations or {}).items():
            cmd.extend(["--attest", f"{k}={v}"])
        res = self.invoke(cmd, allowed_exit_codes=(0, 1, 2))
        payload: Dict[str, Any] = json.loads(res.stdout)
        payload["exitCode"] = res.returncode
        return payload

    def verify_contract(
        self,
        skill_ref: str,
        *,
        session_id: Optional[str] = None,
        attestations: Optional[Mapping[str, str]] = None,
        run_commands: bool = False,
        vars: Optional[Mapping[str, str]] = None,
        target: Optional[str] = None,
    ) -> Dict[str, Any]:
        cmd: List[str] = ["verify-contract", skill_ref, "--cwd", str(self.cwd), "--json"]
        if session_id:
            cmd.extend(["--session", session_id])
        if run_commands:
            cmd.append("--run-commands")
        if target is not None:
            cmd.extend(["--target", target])
        for k, v in (vars or {}).items():
            cmd.extend(["--var", f"{k}={v}"])
        for k, v in (attestations or {}).items():
            cmd.extend(["--attest", f"{k}={v}"])
        res = self.invoke(cmd, allowed_exit_codes=(0, 1, 2))
        payload: Dict[str, Any] = json.loads(res.stdout)
        payload["exitCode"] = res.returncode
        return payload

    def verify_audit_log(self) -> Dict[str, Any]:
        res = self.invoke(["audit-log", "--verify"], allowed_exit_codes=(0, 1))
        return json.loads(res.stdout)

    def doctor(self, *, agents: Optional[Sequence[str]] = None) -> CompletedRun:
        cmd: List[str] = ["doctor"]
        for a in agents or ():
            cmd.extend(["--agent", a])
        return self.invoke(cmd, allowed_exit_codes=(0, 1))

    def integrate(self, *, server_name: str = "search-first") -> Dict[str, Any]:
        res = self.invoke(["integrate", "--format", "json", "--name", server_name])
        return json.loads(res.stdout)

    def contract_from_rules(
        self,
        rules_file: Union[str, Path],
        *,
        out_dir: Optional[Union[str, Path]] = None,
        single: bool = False,
        prefix: Optional[str] = None,
        max_checks: Optional[int] = None,
        suggest_checks: bool = False,
        no_skill_read: bool = False,
        require_skill_read: bool = False,
        write: bool = False,
    ) -> Dict[str, Any]:
        if no_skill_read and require_skill_read:
            raise ValueError("Cannot pass both no_skill_read=True and require_skill_read=True.")
        rf = Path(rules_file).expanduser()
        abs_rf = rf.resolve() if rf.is_absolute() else (self.cwd / rf).resolve()
        cmd: List[str] = ["contract", "from-rules", str(abs_rf), "--json"]
        if out_dir is not None:
            od = Path(out_dir).expanduser()
            abs_od = od.resolve() if od.is_absolute() else (self.cwd / od).resolve()
            cmd.extend(["--out-dir", str(abs_od)])
        if single:
            cmd.append("--single")
        if prefix:
            cmd.extend(["--prefix", prefix])
        if max_checks is not None:
            cmd.extend(["--max-checks", str(max_checks)])
        if suggest_checks:
            cmd.append("--suggest-checks")
        if no_skill_read:
            cmd.append("--no-skill-read")
        if require_skill_read:
            cmd.append("--require-skill-read")
        if write:
            cmd.append("--yes")
        res = self.invoke(cmd)
        return json.loads(res.stdout)


class SearchFirstMcpClient:
    """
    Persistent JSON-RPC 2.0 stdio client for `search-first`'s 8-tool MCP server.
    Eliminates Node.js cold-spawn latency across multi-turn Python agent workflows.
    """

    def __init__(
        self,
        *,
        cwd: Optional[Union[str, Path]] = None,
        home_dir: Optional[Union[str, Path]] = None,
        data_dir: Optional[Union[str, Path]] = None,
        mcp_entry_path: Optional[Union[str, Path]] = None,
        node_bin: Optional[str] = None,
    ) -> None:
        self.cwd = Path(cwd).resolve() if cwd is not None else Path.cwd().resolve()
        self.home_dir = Path(home_dir).resolve() if home_dir is not None else None
        self.data_dir = Path(data_dir).resolve() if data_dir is not None else None
        self.node_bin = _resolve_node_bin(node_bin)
        self.entry_path = resolve_mcp_entry(
            mcp_entry_path=mcp_entry_path,
            home_dir=self.home_dir,
            cwd=self.cwd,
        )
        self._proc: Optional[subprocess.Popen[str]] = None
        self._lock = threading.Lock()
        self._req_id = 0

    def _ensure_started(self) -> subprocess.Popen[str]:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc
        env = dict(os.environ)
        if self.home_dir is not None:
            home_str = str(self.home_dir)
            env["SEARCH_FIRST_HOME"] = home_str
            if os.name != "nt":
                env["HOME"] = home_str
        if self.data_dir is not None:
            env["SEARCH_FIRST_DATA_DIR"] = str(self.data_dir)
        self._proc = subprocess.Popen(
            [self.node_bin, str(self.entry_path)],
            cwd=str(self.cwd),
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        self._rpc_raw(
            "initialize",
            {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "search-first-python-sdk", "version": SEARCH_FIRST_SDK_VERSION},
            },
        )
        return self._proc

    def _rpc_raw(self, method: str, params: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
        if self._proc is None or self._proc.stdin is None or self._proc.stdout is None:
            raise SearchFirstError("MCP subprocess is not started.")
        self._req_id += 1
        req_id = self._req_id
        frame = json.dumps({"jsonrpc": "2.0", "id": req_id, "method": method, "params": dict(params or {})})
        self._proc.stdin.write(frame + "\n")
        self._proc.stdin.flush()
        line = self._proc.stdout.readline()
        if not line:
            stderr_out = self._proc.stderr.read() if self._proc.stderr else ""
            raise SearchFirstError(f"MCP server closed stdout unexpectedly: {stderr_out.strip()}")
        resp: Dict[str, Any] = json.loads(line)
        if "error" in resp and resp["error"]:
            raise SearchFirstError(f"MCP RPC error ({method}): {resp['error']}")
        return resp.get("result", {})

    def request(self, method: str, params: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
        with self._lock:
            self._ensure_started()
            return self._rpc_raw(method, params)

    def list_tools(self) -> List[Dict[str, Any]]:
        result = self.request("tools/list")
        return list(result.get("tools", []))

    def call_tool(self, name: str, arguments: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
        result = self.request("tools/call", {"name": name, "arguments": dict(arguments or {})})
        content = result.get("content") or []
        text = content[0].get("text", "") if content and isinstance(content[0], dict) else ""
        if result.get("isError"):
            raise SearchFirstError(f"MCP tool {name} returned error: {text}")
        if name == "get_skill_instructions":
            meta = dict(result.get("_meta") or {})
            return {"text": text, **meta}
        try:
            return json.loads(text) if text else {}
        except json.JSONDecodeError:
            return {"text": text}

    def search_capabilities(
        self,
        query: Optional[str] = None,
        *,
        queries: Optional[Sequence[str]] = None,
        lean: bool = True,
        mode: str = "auto",
        kind: str = "all",
        limit: int = 3,
        session_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        args: Dict[str, Any] = {"lean": lean, "mode": mode, "kind": kind, "limit": limit}
        if query:
            args["query"] = query
        if queries:
            args["queries"] = list(queries)
        if session_id:
            args["session_id"] = session_id
        return self.call_tool("search_capabilities", args)

    def get_skill_instructions(
        self,
        skill_id: Optional[str] = None,
        *,
        skill_ids: Optional[Sequence[str]] = None,
        section: str = "auto",
        query: Optional[str] = None,
        budget: Optional[int] = None,
        known_key: Optional[str] = None,
        session_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        args: Dict[str, Any] = {"section": section}
        if skill_ids:
            args["skill_ids"] = list(skill_ids)
        elif skill_id:
            args["skill_id"] = skill_id
        else:
            raise ValueError("Provide skill_id or skill_ids")
        if query:
            args["query"] = query
        if budget is not None:
            args["budget"] = budget
        if known_key:
            args["known_key"] = known_key
        if session_id:
            args["session_id"] = session_id
        return self.call_tool("get_skill_instructions", args)

    def verify_completion(
        self,
        *,
        session_id: Optional[str] = None,
        required_skills: Optional[Sequence[str]] = None,
        required_commands: Optional[Sequence[str]] = None,
        required_red_green: Optional[Sequence[str]] = None,
        attestations: Optional[Mapping[str, str]] = None,
        include_receipt: bool = True,
    ) -> Dict[str, Any]:
        args: Dict[str, Any] = {"include_receipt": include_receipt, "cwd": str(self.cwd)}
        if session_id:
            args["session_id"] = session_id
        if required_skills:
            args["required_skills"] = list(required_skills)
        if required_commands:
            args["required_commands"] = list(required_commands)
        if required_red_green:
            args["required_red_green"] = list(required_red_green)
        if attestations:
            args["attestations"] = dict(attestations)
        return self.call_tool("verify_completion", args)

    def close(self) -> None:
        with self._lock:
            proc = self._proc
            self._proc = None
            if proc is not None:
                try:
                    if proc.stdin and not proc.stdin.closed:
                        proc.stdin.close()
                    if proc.poll() is None:
                        proc.wait(timeout=2.0)
                except Exception:
                    try:
                        proc.kill()
                        proc.wait(timeout=2.0)
                    except Exception:
                        pass
                finally:
                    for stream in (proc.stdout, proc.stderr):
                        if stream is not None and not stream.closed:
                            try:
                                stream.close()
                            except Exception:
                                pass

    def __enter__(self) -> "SearchFirstMcpClient":
        self._ensure_started()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()
