from __future__ import annotations

import shutil
import sys
import tempfile
import unittest
from pathlib import Path

PYTHON_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = PYTHON_ROOT.parent
if str(PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(PYTHON_ROOT))

from search_first import SearchFirstClient, SearchFirstMcpClient  # noqa: E402


class SearchFirstPythonSdkTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="sf-pysdk-")
        self.base = Path(self._tmp.name)
        self.home_dir = self.base / "home"
        self.data_dir = self.base / "data"
        self.cwd = self.base / "project"
        self.skills_dir = self.home_dir / ".agents" / "skills"
        for d in (self.home_dir, self.data_dir, self.cwd, self.skills_dir):
            d.mkdir(parents=True, exist_ok=True)
        shutil.copytree(REPO_ROOT / "evals" / "fixtures" / "contracts", self.skills_dir, dirs_exist_ok=True)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_cli_client_search_read_red_green_and_hmac_verify(self) -> None:
        cli = SearchFirstClient(cwd=self.cwd, home_dir=self.home_dir, data_dir=self.data_dir)
        cli.invoke(["sync"])

        search_res = cli.search("postgres sql migration transaction", lean=True, session_id="py-s1")
        matches = search_res.get("matches", [])
        self.assertGreaterEqual(len(matches), 1)
        self.assertEqual(matches[0]["id"], "sql-migration-pro")

        first_read = cli.read("tdd-bugfix-contract", section="auto", session_id="py-s1")
        self.assertIn("key", first_read)
        reused_read = cli.read(
            "tdd-bugfix-contract",
            section="auto",
            known_key=first_read["key"],
            session_id="py-s1",
        )
        self.assertTrue(reused_read.get("reused"))

        # RED -> code mutation -> GREEN reproduction proof from Python
        bug_script = self.cwd / "calc.py"
        test_script = self.cwd / "test_calc.py"
        bug_script.write_text("def discount(v):\n    return v + 10\n", encoding="utf-8")
        test_script.write_text(
            "from calc import discount\nassert discount(100) == 90\n",
            encoding="utf-8",
        )

        red_run = cli.run_command([sys.executable, "-B", "test_calc.py"], session_id="py-rg")
        self.assertNotEqual(red_run.returncode, 0)

        bug_script.write_text("def discount(v):\n    return v - 10\n", encoding="utf-8")
        green_run = cli.run_command([sys.executable, "-B", "test_calc.py"], session_id="py-rg")
        self.assertEqual(green_run.returncode, 0, green_run.stderr or green_run.stdout)

        expected_cmd = f"{sys.executable} -B test_calc.py"
        ver = cli.verify_evidence(session_id="py-rg", required_red_green=[expected_cmd])
        self.assertEqual(ver["exitCode"], 0)
        self.assertTrue(ver["complete"])
        self.assertEqual(ver["receipt"]["status"], "pass")

        audit_check = cli.verify_audit_log()
        self.assertTrue(audit_check["ok"])
        self.assertTrue(audit_check["sealed"])

        integ = cli.integrate(server_name="custom-py-agent")
        self.assertIn("custom-py-agent", integ["mcpServer"]["mcpServersJson"]["mcpServers"])
        self.assertLessEqual(integ["standingRuleTokens"], 200)

        rules_md = self.cwd / "RULES.md"
        rules_md.write_text(
            "## اللودنس والصوت\n"
            "- ضبط الصوت عند -14 LUFS قبل التصدير.\n"
            "- مراجعة الأبعاد 1080×1920.\n"
            "- قاعدة ثالثة.\n"
            "- قاعدة رابعة.\n"
            "- قاعدة خامسة.\n",
            encoding="utf-8",
        )
        draft = cli.contract_from_rules(rules_md, max_checks=10, suggest_checks=True)
        self.assertFalse(draft["written"])
        self.assertEqual(len(draft["skills"]), 1)
        skill = draft["skills"][0]
        self.assertTrue(skill["validation"]["valid"])
        self.assertEqual(skill["attestedCheckCount"], 5)
        self.assertEqual(skill["engineCheckCount"], 1)
        self.assertTrue(len(skill["suggestedChecks"]) >= 2)

    def test_persistent_mcp_stdio_client_roundtrip(self) -> None:
        with SearchFirstMcpClient(cwd=self.cwd, home_dir=self.home_dir, data_dir=self.data_dir) as mcp:
            tools = mcp.list_tools()
            self.assertEqual(len(tools), 8)

            res = mcp.search_capabilities("firestore security rules", lean=True, session_id="py-mcp-1")
            self.assertEqual(res["matches"][0]["id"], "firestore-rules-guard")

            loaded = mcp.get_skill_instructions("tdd-bugfix-contract", section="auto", session_id="py-mcp-1")
            self.assertTrue(len(loaded["text"]) > 20)
            self.assertTrue(len(loaded["key"]) >= 8)

            unver = mcp.verify_completion(
                session_id="py-mcp-1",
                required_skills=["tdd-bugfix-contract"],
                required_commands=["node --test"],
            )
            self.assertFalse(unver["complete"])
            self.assertEqual(unver["receipt"]["status"], "unverified")


if __name__ == "__main__":
    unittest.main()
