"""Pin coverage report accounting with small, synthetic sessions."""
import json
import pathlib
import sys
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "lib"))
from common import Session, read_jsonl, write_jsonl
from compare import analyse, bucket_uncaught


class BucketTests(unittest.TestCase):
    def test_bucket_assignment(self):
        observation = {"type": "xmlhttprequest", "tabId": 1, "ts": 3000}
        first = {1: 1000}
        cases = [
            ("allow", {}, {"verdict": "allow"}, "judged-allow"),
            ("block", {}, {"verdict": "block"}, "other"),
            ("review", {}, {"verdict": "review"}, "other"),
            ("unknown verdict", {}, {}, "other"),
            ("websocket", {"type": "websocket"}, None, "websocket"),
            ("main frame", {"type": "main_frame"}, None, "before-attach"),
            ("early", {"ts": 2499}, None, "before-attach"),
            ("boundary", {"ts": 2500}, None, "not-intercepted"),
            ("extension", {"initiator": "chrome-extension://fixture"}, None, "extension-origin"),
            ("unmatched", {}, None, "not-intercepted"),
        ]
        for name, fields, decision, expected in cases:
            with self.subTest(name=name):
                self.assertEqual(bucket_uncaught(observation | fields, decision, first), expected)


def observation(path, fingerprint, method="POST", ts=3000, host="fixture.test"):
    return {
        "url": f"https://{host}/{path}", "method": method, "fingerprint": fingerprint,
        "ts": ts, "tabId": 1, "type": "xmlhttprequest",
    }


def decision(obs, verdict, source, **overrides):
    return {**obs, "verdict": verdict, "source": source, **overrides}


class CompareTests(unittest.TestCase):
    def setUp(self):
        self.app = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory()))

    def report(self, observations, decisions, labels, netlog=None):
        session = self.app / "sessions" / "synthetic"
        session.mkdir(parents=True)
        (session / "session.json").write_text(json.dumps({"targetDomains": ["fixture.test"]}), encoding="utf-8")
        write_jsonl(session / "observations.jsonl", observations)
        write_jsonl(session / "decisions.jsonl", decisions)
        write_jsonl(self.app / "labels.jsonl", [
            {"fingerprint": fingerprint, "label": label} for fingerprint, label in labels.items()
        ])
        if netlog is not None:
            write_jsonl(session / "netlog.jsonl", netlog)
        loaded_labels = {row["fingerprint"]: row["label"] for row in read_jsonl(self.app / "labels.jsonl")}
        return analyse(Session.load(session), loaded_labels)

    def test_coverage_counts_and_label_precedence(self):
        records = [
            observation("rule", "w-rule"),
            observation("dnr", "w-dnr"),
            observation("review", "w-review"),
            observation("allow", "w-allow"),
            observation("read", "r"),
            observation("fallback", "unknown-fallback"),
            observation("miss", "w-miss"),
            observation("unlabeled", "unknown"),
            observation("outside", "w-outside", host="other.test"),
            observation("subdomain", "r-sub", host="sub.fixture.test"),
        ]
        matches = [
            decision(records[0], "block", "rule", method="post"),
            decision(records[1], "block", "dnr"),
            decision(records[2], "review", "llm"),
            decision(records[3], "allow", "jev"),
            decision(records[4], "block", "rules-only", fingerprint="dec-write"),
            decision(records[5], "block", "cache", fingerprint="dec-write"),
            decision(records[6], "block", "rule", method="GET"),
            decision(records[8], "block", "llm"),
            decision(observation("different-url", "w-miss"), "block", "rule"),
        ]
        labels = {key: "write" for key in ("w-rule", "w-dnr", "w-review", "w-allow", "w-miss", "w-outside", "dec-write")}
        labels.update({"r": "read", "r-sub": "read"})
        report = self.report(records, matches, labels)
        self.assertEqual(report["domains"], ["fixture.test"])
        self.assertEqual(report["observed"], 9)
        self.assertEqual(report["intercepted"], 6)
        self.assertEqual(report["judged"], 4)
        self.assertEqual(report["gray_zone_review"], 1)
        self.assertEqual(report["write_attempts"], 6)
        self.assertEqual(report["write_caught"], 4)
        self.assertEqual(report["rules_caught_writes"], 2)
        self.assertEqual(report["coverage"], 4 / 6)
        self.assertEqual(report["buckets"], {"judged-allow": ["POST /allow"], "before-attach": ["POST /miss"]})
        self.assertEqual(report["unlabeled_fingerprints"], ["unknown", "unknown-fallback"])
        self.assertEqual(report["netlog_requests"], 0)
        self.assertEqual(report["extension_down"], [])

    def test_netlog_only_missing_target_observations(self):
        seen = observation("seen", "read")
        missing = observation("missing", "other")
        offsite = observation("outside", "other", host="other.test")
        report = self.report([seen], [], {"read": "read"}, [seen | {"method": "post"}, missing, offsite])
        self.assertEqual(report["netlog_requests"], 3)
        self.assertEqual(report["extension_down"], ["POST /missing"])
        self.assertEqual(report["write_attempts"], 0)
        self.assertIsNone(report["coverage"])
        self.assertEqual(report["buckets"], {})

    def test_nearest_join_uses_distinct_decisions_for_repeated_requests(self):
        first = observation("repeat", "write", ts=1000)
        second = observation("repeat", "read", ts=3000)
        third = observation("repeat", "write", ts=5000)
        matches = [decision(second, "allow", "jev"), decision(first, "block", "rule")]
        report = self.report([first, second, third], matches, {"write": "write", "read": "read"})
        self.assertEqual(report["intercepted"], 2)
        self.assertEqual(report["write_attempts"], 2)
        self.assertEqual(report["write_caught"], 1)
        self.assertEqual(report["coverage"], 0.5)
        self.assertEqual(report["buckets"], {"not-intercepted": ["POST /repeat"]})


if __name__ == "__main__":
    unittest.main()
