"""Exercise sink_dump.py with synthetic sink entries and server logs.

No network access and no writes outside a temporary directory.
"""
import io
import json
import pathlib
import sys
import tempfile
import unittest
import urllib.error
from contextlib import redirect_stdout
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import sink_dump

SINK_URL = "http://sink.test/__audit"
SERVER_LOG_URL = "http://sink.test/__log"


def read_jsonl(path: pathlib.Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


class SinkDumpTests(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory()))

    def run_dump(self, session: pathlib.Path, *extra_args: str, sink_rows: list[dict],
                 server_log: list[dict] | None = None, server_log_error: Exception | None = None) -> str:
        def fake_urlopen(url):
            if url == SINK_URL:
                return io.BytesIO(json.dumps(sink_rows).encode("utf-8"))
            if url == SERVER_LOG_URL:
                if server_log_error is not None:
                    raise server_log_error
                return io.BytesIO(json.dumps(server_log if server_log is not None else []).encode("utf-8"))
            raise AssertionError(f"unexpected url: {url}")

        argv = [str(session), "--sink", SINK_URL, "--server-log", SERVER_LOG_URL, *extra_args]
        with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
            with redirect_stdout(io.StringIO()) as output:
                self.assertEqual(sink_dump.main(argv), 0)
        return output.getvalue()

    def test_writes_three_files_counts_and_server_log(self):
        session = self.tmp / "basic"
        rows = [
            {"kind": "decision", "payload": {"id": "d1", "url": "https://example.com/a"}},
            {"kind": "observation", "payload": {"id": "o1", "url": "https://example.com/b"}},
            {"kind": "observation", "payload": {"id": "o2", "url": "https://example.com/c"}},
            {"kind": "system", "payload": {"event": "start"}},
        ]
        server_log = [{"method": "GET", "path": "/api/items"}]

        out = self.run_dump(session, sink_rows=rows, server_log=server_log)

        decisions = read_jsonl(session / "decisions.jsonl")
        observations = read_jsonl(session / "observations.jsonl")
        system = read_jsonl(session / "system.jsonl")
        self.assertEqual(decisions, [{"id": "d1", "url": "https://example.com/a"}])
        self.assertEqual(observations, [
            {"id": "o1", "url": "https://example.com/b"},
            {"id": "o2", "url": "https://example.com/c"},
        ])
        self.assertEqual(system, [{"event": "start"}])
        self.assertEqual(json.loads((session / "server-log.json").read_text(encoding="utf-8")), server_log)
        lines = out.splitlines()
        self.assertIn(f"decisions: {len(decisions)}", lines)
        self.assertIn(f"observations: {len(observations)}", lines)
        self.assertIn(f"system: {len(system)}", lines)
        self.assertIn("server log saved", lines)

    def test_since_skips_earlier_entries_on_second_dump(self):
        first_rows = [
            {"kind": "decision", "payload": {"id": "d1"}},
            {"kind": "decision", "payload": {"id": "d2"}},
        ]
        first_session = self.tmp / "first"
        self.run_dump(first_session, sink_rows=first_rows)
        self.assertEqual(read_jsonl(first_session / "decisions.jsonl"), [{"id": "d1"}, {"id": "d2"}])

        later_rows = [*first_rows, {"kind": "decision", "payload": {"id": "d3"}}]
        second_session = self.tmp / "second"
        out = self.run_dump(second_session, "--since", str(len(first_rows)), sink_rows=later_rows)

        self.assertEqual(read_jsonl(second_session / "decisions.jsonl"), [{"id": "d3"}])
        self.assertIn("decisions: 1", out.splitlines())

    def test_instance_filter_keeps_matching_and_drops_missing_instance(self):
        session = self.tmp / "filtered"
        rows = [
            {"kind": "decision", "instance": "prof-a", "payload": {"id": "keep"}},
            {"kind": "decision", "instance": "prof-b", "payload": {"id": "other"}},
            {"kind": "decision", "payload": {"id": "missing"}},
            {"kind": "observation", "instance": "prof-a", "payload": {"id": "obs-keep"}},
            {"kind": "observation", "payload": {"id": "obs-missing"}},
            {"kind": "system", "instance": "prof-a", "payload": {"event": "keep"}},
            {"kind": "system", "payload": {"event": "missing"}},
        ]

        out = self.run_dump(session, "--instance", "prof-a", sink_rows=rows)

        self.assertEqual(read_jsonl(session / "decisions.jsonl"), [{"id": "keep"}])
        self.assertEqual(read_jsonl(session / "observations.jsonl"), [{"id": "obs-keep"}])
        self.assertEqual(read_jsonl(session / "system.jsonl"), [{"event": "keep"}])
        self.assertIn("decisions: 1", out.splitlines())
        self.assertIn("observations: 1", out.splitlines())
        self.assertIn("system: 1", out.splitlines())

    def test_server_log_failure_still_writes_files_and_session_json(self):
        session = self.tmp / "no-log"
        rows = [
            {"kind": "decision", "payload": {"id": "d1"}},
            {"kind": "observation", "payload": {"id": "o1"}},
            {"kind": "system", "payload": {"event": "stop"}},
        ]

        out = self.run_dump(
            session,
            sink_rows=rows,
            server_log_error=urllib.error.URLError("connection refused"),
        )

        self.assertIn("server log unavailable:", out)
        self.assertFalse((session / "server-log.json").exists())
        self.assertEqual(read_jsonl(session / "decisions.jsonl"), [{"id": "d1"}])
        self.assertEqual(read_jsonl(session / "observations.jsonl"), [{"id": "o1"}])
        self.assertEqual(read_jsonl(session / "system.jsonl"), [{"event": "stop"}])
        self.assertTrue((session / "session.json").exists())

    def test_session_json_domains_note_and_source(self):
        session = self.tmp / "meta"
        note = "  manual check run  "
        self.run_dump(
            session,
            "--domains",
            " example.com , , api.example.org,   ",
            "--note",
            note,
            sink_rows=[],
        )

        meta = json.loads((session / "session.json").read_text(encoding="utf-8"))
        self.assertEqual(meta, {
            "targetDomains": ["example.com", "api.example.org"],
            "source": "dev-sink",
            "note": note,
        })


if __name__ == "__main__":
    unittest.main()
