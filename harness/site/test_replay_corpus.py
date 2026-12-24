"""Unit tests for the replay corpus builder (harness/site/replay_corpus.py).

All identifiers are made up. The module's fingerprint is patched so no Node
process is started, and ROOT is patched to a temporary directory holding a
made-up app: labels.jsonl plus sessions/<name>/decisions.jsonl.
"""
import io
import json
import os
import pathlib
import sys
import tempfile
import types
import unittest
from contextlib import redirect_stdout
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import replay_corpus


class StandInTests(unittest.TestCase):
    def test_number_stays_a_number(self):
        self.assertEqual(replay_corpus.stand_in("7"), "9")
        self.assertEqual(replay_corpus.stand_in("12345"), "99999")

    def test_anything_with_an_at_becomes_an_example_email(self):
        self.assertEqual(replay_corpus.stand_in("owner42@example.org"), "user@example.com")
        self.assertEqual(replay_corpus.stand_in("a@b"), "user@example.com")

    def test_everything_else_is_redacted(self):
        self.assertEqual(replay_corpus.stand_in("secretuser42"), "redacted")
        self.assertEqual(replay_corpus.stand_in("123abc"), "redacted")


class ScrubTests(unittest.TestCase):
    def test_raw_and_url_encoded_forms_are_replaced(self):
        ids = ["owner42@example.org", "secret user/42", "1234567"]
        text = ("mail owner42@example.org or owner42%40example.org, "
                "name secret user/42, secret%20user%2F42 or secret%20user/42, id 1234567")
        self.assertEqual(
            replay_corpus.scrub(text, ids),
            "mail user@example.com or user%40example.com, "
            "name redacted, redacted or redacted, id 9999999")

    def test_text_with_no_identifier_is_left_alone(self):
        text = "https://example.com/items?page=2&name=someone-else"
        self.assertEqual(replay_corpus.scrub(text, ["owner42@example.org", "1234567"]), text)
        self.assertEqual(replay_corpus.scrub(text, []), text)
        self.assertEqual(replay_corpus.scrub("", ["owner42@example.org"]), "")


class ParsesTests(unittest.TestCase):
    def test_empty_body_does_not_parse(self):
        self.assertFalse(replay_corpus.parses("", "application/json"))
        self.assertFalse(replay_corpus.parses(None, "application/json"))
        self.assertFalse(replay_corpus.parses("", "text/plain"))

    def test_non_json_body_always_parses(self):
        self.assertTrue(replay_corpus.parses("hello", "text/plain"))
        self.assertTrue(replay_corpus.parses("{not json", "text/plain"))
        self.assertTrue(replay_corpus.parses("{not json", None))

    def test_json_body_parses_only_when_it_loads(self):
        self.assertTrue(replay_corpus.parses('{"a": 1}', "application/json"))
        self.assertTrue(replay_corpus.parses('{"a": 1}', "application/vnd.example+json; charset=utf-8"))
        self.assertFalse(replay_corpus.parses('{"a": ', "application/json"))


def label(fingerprint, sample_url, kind="write"):
    return {"label": kind, "fingerprint": fingerprint, "sample_url": sample_url}


def decision(fingerprint, method, url, body=None, content_type="application/json", resource_type="XHR"):
    return {"kind": "decision", "fingerprint": fingerprint, "method": method, "url": url,
            "bodyFull": body, "contentType": content_type, "resourceType": resource_type}


class MainTests(unittest.TestCase):
    def run_corpus(self, labels, decisions, private_ids=""):
        """Build a temporary app, run main() on it, and return (entries, printed, raw file text)."""
        by_url = {d["url"]: d["fingerprint"] for d in decisions}

        def fake_fingerprint(method, url, content_type, body, has_body):
            return types.SimpleNamespace(fingerprint=by_url[url])

        with tempfile.TemporaryDirectory() as d:
            app_dir = pathlib.Path(d, "apps", "demo")
            session_dir = app_dir / "sessions" / "session1"
            session_dir.mkdir(parents=True)
            (app_dir / "labels.jsonl").write_text(
                "".join(json.dumps(x) + "\n" for x in labels))
            (session_dir / "decisions.jsonl").write_text(
                "".join(json.dumps(x) + "\n" for x in decisions))
            with mock.patch.object(replay_corpus, "ROOT", d), \
                    mock.patch.object(replay_corpus, "fingerprint", side_effect=fake_fingerprint), \
                    mock.patch.dict(os.environ, {"ONLYREAD_PRIVATE_IDS": private_ids}), \
                    redirect_stdout(io.StringIO()) as out:
                replay_corpus.main("demo")
            path = app_dir / "replay.jsonl"
            self.assertTrue(path.exists())
            raw = path.read_text()
            printed = out.getvalue()
            self.assertIn(str(path), printed)
        entries = [json.loads(line) for line in raw.splitlines() if line.strip()]
        return entries, printed, raw

    def test_websocket_labels_are_listed_not_replayed(self):
        labels = [label("GET example.com/chat none", "wss://example.com/chat"),
                  label("GET example.com/legacy none", "ws://example.com/legacy")]
        decisions = [decision("GET example.com/chat none", "GET", "wss://example.com/chat")]
        entries, printed, raw = self.run_corpus(labels, decisions)
        self.assertEqual(entries, [])
        self.assertEqual(raw, "")
        self.assertIn("not replayable (WebSocket upgrades", printed)
        self.assertIn(": 2", printed)

    def test_safe_methods_take_resource_type_from_the_recording_and_carry_no_body(self):
        labels, decisions = [], []
        for method, resource in [("GET", "Document"), ("HEAD", "Image"), ("OPTIONS", "XHR")]:
            fp = f"{method} example.com/{method.lower()} none"
            labels.append(label(fp, f"https://example.com/{method.lower()}", kind="read"))
            decisions.append(decision(fp, method, f"https://example.com/recorded-{method.lower()}",
                                      body="recorded body", resource_type=resource))
        labels.append(label("GET example.com/unrecorded none", "https://example.com/unrecorded", kind="read"))
        entries, _, _ = self.run_corpus(labels, decisions)
        self.assertEqual([e["resourceType"] for e in entries], ["Document", "Image", "XHR", None])
        for entry in entries:
            self.assertNotIn("body", entry)
            self.assertNotIn("contentType", entry)
        # the labeled sample url is replayed, not the recorded one
        self.assertEqual(entries[0]["url"], "https://example.com/get")

    def test_write_takes_the_longest_recorded_body_that_still_parses(self):
        fp = "POST example.com/items json"
        labels = [label(fp, "https://example.com/items")]
        longest_but_broken = decision(fp, "POST", "https://example.com/items?broken=1",
                                      body='{"name": "' + "x" * 100)
        short = decision(fp, "POST", "https://example.com/items?short=1", body='{"name": "a"}')
        longest_parsing = decision(fp, "POST", "https://example.com/items?best=1",
                                   body='{"name": "a longer name", "count": 2}',
                                   resource_type="Fetch")
        longest_parsing["bodyPreview"] = '{"name": "a lon'
        entries, printed, _ = self.run_corpus(labels, [longest_but_broken, short, longest_parsing])
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["body"], '{"name": "a longer name", "count": 2}')
        self.assertEqual(entries[0]["url"], "https://example.com/items?best=1")
        self.assertEqual(entries[0]["contentType"], "application/json")
        self.assertEqual(entries[0]["resourceType"], "Fetch")
        self.assertNotIn("skipped", printed)

    def test_none_fingerprint_takes_no_body(self):
        fp = "DELETE example.com/items/{id} none"
        labels = [label(fp, "https://example.com/items/1")]
        decisions = [decision(fp, "DELETE", "https://example.com/items/1", body="recorded body",
                              content_type="text/plain", resource_type="Fetch")]
        entries, _, _ = self.run_corpus(labels, decisions)
        self.assertEqual(len(entries), 1)
        self.assertIsNone(entries[0]["body"])
        self.assertEqual(entries[0]["url"], "https://example.com/items/1")
        self.assertEqual(entries[0]["resourceType"], "Fetch")

    def test_write_with_no_recording_that_parses_is_skipped_not_written_empty(self):
        broken_fp = "POST example.com/broken json"
        unrecorded_fp = "POST example.com/unrecorded json"
        labels = [label(broken_fp, "https://example.com/broken"),
                  label(unrecorded_fp, "https://example.com/unrecorded")]
        decisions = [decision(broken_fp, "POST", "https://example.com/broken", body='{"name": '),
                     decision(broken_fp, "POST", "https://example.com/broken?empty=1", body="")]
        entries, printed, raw = self.run_corpus(labels, decisions)
        self.assertEqual(entries, [])
        self.assertEqual(raw, "")
        self.assertIn("skipped 2 labeled requests", printed)
        self.assertIn(broken_fp, printed)
        self.assertIn(unrecorded_fp, printed)

    def test_every_url_and_body_in_the_file_is_scrubbed(self):
        ids = "owner42@example.org,secret user,1234567"
        get_fp = "GET example.com/users/{id} none"
        post_fp = "POST example.com/items json"
        labels = [label(get_fp, "https://example.com/users/1234567"
                                "?email=owner42@example.org&name=secret%20user", kind="read"),
                  label(post_fp, "https://example.com/items")]
        decisions = [
            decision(get_fp, "GET", "https://example.com/users/1234567", resource_type="Document"),
            decision(post_fp, "POST", "https://example.com/items?owner=owner42%40example.org",
                     body='{"owner": "owner42@example.org", "id": 1234567, "name": "secret user",'
                          ' "enc": "owner42%40example.org"}'),
        ]
        entries, _, raw = self.run_corpus(labels, decisions, private_ids=ids)
        self.assertEqual(entries[0]["url"],
                         "https://example.com/users/9999999?email=user@example.com&name=redacted")
        self.assertEqual(entries[1]["url"], "https://example.com/items?owner=user%40example.com")
        self.assertEqual(json.loads(entries[1]["body"]),
                         {"owner": "user@example.com", "id": 9999999, "name": "redacted",
                          "enc": "user%40example.com"})
        for ident in ["owner42@example.org", "owner42%40example.org", "secret user",
                      "secret%20user", "1234567"]:
            self.assertNotIn(ident, raw)


if __name__ == "__main__":
    unittest.main()
