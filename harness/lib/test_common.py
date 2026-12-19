import json
import pathlib
import tempfile
import unittest

from common import Session, host_of, is_target, nearest_join, path_of, read_jsonl, split_sink, write_jsonl
from fingerprint import fingerprint, fingerprint_observation


class JsonlTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = pathlib.Path(tmp.name)

    def test_read_missing_file_is_empty(self):
        self.assertEqual(read_jsonl(self.dir / "absent.jsonl"), [])

    def test_read_skips_blank_lines(self):
        path = self.dir / "rows.jsonl"
        path.write_text('{"a": 1}\n\n   \n{"a": 2}\n')
        self.assertEqual(read_jsonl(path), [{"a": 1}, {"a": 2}])

    def test_write_counts_rows_and_keeps_non_ascii_readable(self):
        path = self.dir / "nested" / "rows.jsonl"
        rows = [{"note": "café"}, {"note": "日本語"}]
        self.assertEqual(write_jsonl(path, iter(rows)), 2)
        text = path.read_text(encoding="utf-8")
        self.assertIn("café", text)
        self.assertIn("日本語", text)
        self.assertEqual(read_jsonl(path), rows)


class UrlTests(unittest.TestCase):
    def test_host_of(self):
        self.assertEqual(host_of("https://Api.Example.com/v1/items?q=1"), "api.example.com")
        self.assertEqual(host_of("https://example.com:8443/v1"), "example.com")
        self.assertEqual(host_of("not a url"), "")

    def test_path_of(self):
        self.assertEqual(path_of("https://example.com/v1/items?q=1#top"), "/v1/items")
        self.assertEqual(path_of("https://example.com:8443/v1"), "/v1")
        self.assertEqual(path_of("not a url"), "not a url")

    def test_is_target(self):
        self.assertTrue(is_target("example.com", ["example.com"]))
        self.assertTrue(is_target("API.example.com", ["Example.com"]))
        self.assertFalse(is_target("not-example.com", ["example.com"]))
        self.assertFalse(is_target("example.com.evil.test", ["example.com"]))
        self.assertFalse(is_target("example.com", []))


class SplitSinkTests(unittest.TestCase):
    def test_routes_each_kind(self):
        rows = [
            {"kind": "decision", "payload": {"url": "https://example.com/a"}},
            {"kind": "decision", "payload": {"kind": "system", "event": "start"}},
            {"kind": "observation", "payload": {"url": "https://example.com/b"}},
            {"kind": "system", "payload": {"event": "stop"}},
            {"kind": "other", "payload": {"ignored": True}},
        ]
        self.assertEqual(split_sink(rows), {
            "decisions": [{"url": "https://example.com/a"}],
            "observations": [{"url": "https://example.com/b"}],
            "system": [{"kind": "system", "event": "start"}, {"event": "stop"}],
        })


class NearestJoinTests(unittest.TestCase):
    def key(self, row):
        return row["k"]

    def test_takes_the_closest_row_in_the_window(self):
        left = [{"k": "a", "ts": 1000}]
        right = [{"k": "a", "ts": 3500}, {"k": "a", "ts": 1200}, {"k": "b", "ts": 1000}]
        self.assertEqual(nearest_join(left, right, self.key), {0: 1})

    def test_never_uses_a_row_twice(self):
        left = [{"k": "a", "ts": 1000}, {"k": "a", "ts": 1010}]
        right = [{"k": "a", "ts": 1005}, {"k": "a", "ts": 2500}]
        self.assertEqual(nearest_join(left, right, self.key), {0: 0, 1: 1})

    def test_none_outside_the_window(self):
        left = [{"k": "a", "ts": 0}, {"k": "c", "ts": 0}]
        right = [{"k": "a", "ts": 3001}, {"k": "c", "ts": 3000}]
        self.assertEqual(nearest_join(left, right, self.key), {0: None, 1: 1})
        self.assertEqual(nearest_join(left, right, self.key, window_ms=5000), {0: 0, 1: 1})


URL = "https://example.com/api/notes"
FULL_BODY = json.dumps({"title": "t", "tags": ["a", "b"], "body": "x" * 40})
PREVIEW = FULL_BODY[:30]


class SessionLoadTests(unittest.TestCase):
    def write_session(self, decisions, observations, config=None):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        d = pathlib.Path(tmp.name)
        write_jsonl(d / "decisions.jsonl", decisions)
        write_jsonl(d / "observations.jsonl", observations)
        (d / "server-log.json").write_text(json.dumps([{"path": "/api/notes"}]))
        if config is not None:
            (d / "session.json").write_text(json.dumps(config))
        return d

    def decision(self, ts, **extra):
        return {"kind": "decision", "method": "POST", "url": URL, "ts": ts,
                "contentType": "application/json", "bodyFull": FULL_BODY, **extra}

    def observation(self, ts, url=URL):
        return {"method": "POST", "url": url, "ts": ts, "bodyPreview": PREVIEW}

    def test_drops_rows_that_are_not_decisions(self):
        d = self.write_session([self.decision(1000), {"kind": "system", "event": "start"}], [])
        session = Session.load(d)
        self.assertEqual([x["ts"] for x in session.decisions], [1000])
        self.assertEqual(session.server_log, [{"path": "/api/notes"}])

    def test_observation_borrows_the_paired_decisions_full_body(self):
        full = fingerprint("POST", URL, "application/json", FULL_BODY, True).fingerprint
        preview = fingerprint_observation({"method": "POST", "url": URL, "bodyPreview": PREVIEW})
        self.assertNotEqual(full, preview, "the cut preview must fingerprint differently for this test to mean anything")

        d = self.write_session([self.decision(10_000)], [self.observation(12_500), self.observation(20_000)])
        session = Session.load(d)
        self.assertEqual(session.observations[0]["fingerprint"], full)
        self.assertEqual(session.observations[1]["fingerprint"], preview)

    def test_observation_with_no_pair_uses_its_own_preview(self):
        other = "https://example.com/api/other"
        d = self.write_session([self.decision(10_000)], [self.observation(10_000, url=other)])
        session = Session.load(d)
        self.assertEqual(
            session.observations[0]["fingerprint"],
            fingerprint_observation({"method": "POST", "url": other, "bodyPreview": PREVIEW}),
        )

    def test_target_domains_reads_session_json(self):
        d = self.write_session([self.decision(1000)], [], config={"targetDomains": ["notes.test"]})
        self.assertEqual(Session.load(d).target_domains(), ["notes.test"])

    def test_target_domains_falls_back_to_decision_hosts(self):
        decisions = [
            self.decision(1000),
            self.decision(2000, url="https://b.example.org/x"),
            self.decision(3000, url="chrome-extension://abc/page"),
        ]
        d = self.write_session(decisions, [])
        self.assertEqual(Session.load(d).target_domains(), ["b.example.org", "example.com"])


if __name__ == "__main__":
    unittest.main()
