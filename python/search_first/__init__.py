"""
Official zero-dependency Python SDK for `search-first` (v16.1.0).

Provides:
  - `SearchFirstClient`: Deterministic CLI wrapper for capability routing, capsule/auto skill loading,
    observed command execution (`run`), `RED -> GREEN` reproduction proofs, and HMAC audit verification.
  - `SearchFirstMcpClient`: Persistent JSON-RPC 2.0 stdio MCP client keeping one Node engine process warm
    (<2ms per tool call across LangGraph, CrewAI, AutoGen, OpenHands, or custom Python agent loops).
"""

from .client import (
    SEARCH_FIRST_SDK_VERSION,
    CompletedRun,
    SearchFirstClient,
    SearchFirstError,
    SearchFirstMcpClient,
    resolve_cli_runner,
    resolve_mcp_entry,
)

__version__ = SEARCH_FIRST_SDK_VERSION

__all__ = [
    "__version__",
    "SEARCH_FIRST_SDK_VERSION",
    "CompletedRun",
    "SearchFirstClient",
    "SearchFirstError",
    "SearchFirstMcpClient",
    "resolve_cli_runner",
    "resolve_mcp_entry",
]
