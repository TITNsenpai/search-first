# `search-first` Python SDK (Zero Dependencies)

Official Python 3.9+ bindings for [`search-first`](../README.md) — designed for Python agent frameworks (**LangGraph**, **CrewAI**, **AutoGen**, **OpenHands**, **PydanticAI**, and custom agent loops) with **zero third-party pip dependencies** (Python `stdlib` + Node >= 18).

## Install (Local / Editable)

```bash
pip install -e ./python
```

## Quick Start — Persistent MCP Stdio Client (`<2ms` per call)

`SearchFirstMcpClient` keeps a single warm `search-first` MCP server process open over JSON-RPC stdio, avoiding Node cold-start overhead on every turn:

```python
from search_first import SearchFirstClient, SearchFirstMcpClient

with SearchFirstMcpClient(cwd=".") as sf:
    shortlist = sf.search_capabilities("ترحيل SQL آمن", lean=True, session_id="run-1")
    top_id = shortlist["matches"][0]["id"]

    loaded = sf.get_skill_instructions(top_id, section="auto", query="rollback", session_id="run-1")
    print(loaded["key"], loaded["estimatedTokens"])

# Record RED -> fix -> GREEN command evidence and verify completion receipt
cli = SearchFirstClient(cwd=".")
cli.run_command(["python", "-m", "unittest"], session_id="run-1")
receipt = cli.verify_evidence(
    session_id="run-1",
    required_skills=[top_id],
    required_commands=["python -m unittest"],
)
print(receipt["receipt"]["status"])  # "pass" | "fail" | "unverified"
```
