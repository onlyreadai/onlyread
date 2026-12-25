"""Unit tests for the offline Jev scorer's provider choice and retry behavior.

No network, no key: urllib.request.urlopen is faked and time.sleep is a recorder.
Values are made up; this file does not trip the scrub check.
"""
import io
import json
import os
import pathlib
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import judge_jev


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def read(self):
        return json.dumps(self.payload).encode()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def http_error(code):
    return urllib.error.HTTPError("https://base/p", code, "error", None, io.BytesIO(b"body"))


def set_env(**keys):
    return mock.patch.dict(os.environ, keys)


class ProviderChoiceTests(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.root_patch = mock.patch.object(judge_jev, "ROOT", pathlib.Path(self.tempdir.name))
        self.root_patch.start()

    def tearDown(self):
        self.root_patch.stop()
        self.tempdir.cleanup()

    def test_openrouter_first_when_both_keys_set(self):
        with set_env(OPENROUTER_API_KEY="or-key", AI_GATEWAY_API_KEY="gw-key"):
            self.assertEqual(judge_jev.load_provider(), ("openrouter", "or-key"))

    def test_gateway_when_only_its_key_is_set(self):
        with set_env(OPENROUTER_API_KEY="", AI_GATEWAY_API_KEY="gw-key"):
            self.assertEqual(judge_jev.load_provider(), ("gateway", "gw-key"))

    def test_none_when_neither_key_is_set(self):
        with set_env(OPENROUTER_API_KEY="", AI_GATEWAY_API_KEY=""):
            self.assertIsNone(judge_jev.load_provider())

    def test_preferred_provider_is_used_without_fallback(self):
        with set_env(OPENROUTER_API_KEY="or-key", AI_GATEWAY_API_KEY="gw-key"):
            self.assertEqual(judge_jev.load_provider("gateway"), ("gateway", "gw-key"))
        with set_env(OPENROUTER_API_KEY="or-key", AI_GATEWAY_API_KEY=""):
            self.assertIsNone(judge_jev.load_provider("gateway"))
        with set_env(OPENROUTER_API_KEY="", AI_GATEWAY_API_KEY="gw-key"):
            self.assertIsNone(judge_jev.load_provider("openrouter"))


class CallJevTests(unittest.TestCase):
    def setUp(self):
        self.sleeps = []
        self.sleep_patch = mock.patch("time.sleep", side_effect=lambda s: self.sleeps.append(s))
        self.sleep_patch.start()

    def tearDown(self):
        self.sleep_patch.stop()

    def _capture(self, payload, sleep_log=None):
        captured = {}

        def fake_urlopen(req, timeout=None):
            captured["url"] = req.full_url
            captured["method"] = req.method
            captured["auth"] = req.get_header("Authorization")
            captured["body"] = json.loads(req.data)
            return FakeResponse(payload)

        return fake_urlopen, captured

    def test_posts_to_base_plus_path_with_bearer_and_noul_body(self):
        fake_urlopen, captured = self._capture({"answers": {"write": {"noul": "0.7"}}, "model": "asked"})
        with mock.patch("urllib.request.urlopen", fake_urlopen):
            judge_jev.call_jev("test-key", "https://base", "model-x", {"some": "state"}, path="/p")
        self.assertEqual(captured["url"], "https://base/p")
        self.assertEqual(captured["method"], "POST")
        self.assertEqual(captured["auth"], "Bearer test-key")
        self.assertEqual(captured["body"], {
            "model": "model-x",
            "state": {"some": "state"},
            "questions": {"write": {"type": "noul", "instructions": judge_jev.WRITE_QUESTION}},
        })

    def test_returns_score_as_float_and_returned_model(self):
        fake_urlopen, _ = self._capture({"answers": {"write": {"noul": "0.7"}}, "model": "response-model"})
        with mock.patch("urllib.request.urlopen", fake_urlopen), mock.patch.object(judge_jev.time, "time", side_effect=[10.0, 10.25]):
            score, ms, model = judge_jev.call_jev("k", "https://base", "asked-model", {})
        self.assertEqual(score, 0.7)
        self.assertIsInstance(score, float)
        self.assertEqual(ms, 250)
        self.assertIsInstance(ms, int)
        self.assertEqual(model, "response-model")

    def test_response_model_wins_over_asked_model(self):
        # the response's own model wins when present
        fake_urlopen, _ = self._capture({"answers": {"write": {"noul": "0.5"}}, "model": "different-model"})
        with mock.patch("urllib.request.urlopen", fake_urlopen):
            _, _, model = judge_jev.call_jev("k", "https://base", "asked-model", {})
        self.assertEqual(model, "different-model")

    def test_response_omitting_model_falls_back_to_asked(self):
        fake_urlopen, _ = self._capture({"answers": {"write": {"noul": "0.5"}}})
        with mock.patch("urllib.request.urlopen", fake_urlopen):
            _, _, model = judge_jev.call_jev("k", "https://base", "asked-model", {})
        self.assertEqual(model, "asked-model")

    def test_missing_answers_write_noul_raises(self):
        fake_urlopen, _ = self._capture({"answers": {"write": {}}})
        with mock.patch("urllib.request.urlopen", fake_urlopen):
            with self.assertRaises(KeyError):
                judge_jev.call_jev("k", "https://base", "m", {})

        fake_urlopen, _ = self._capture({"answers": {}})
        with mock.patch("urllib.request.urlopen", fake_urlopen):
            with self.assertRaises(KeyError):
                judge_jev.call_jev("k", "https://base", "m", {})

    def test_retryable_status_retries_then_succeeds(self):
        calls = []

        def fake_urlopen(req, timeout=None):
            calls.append(1)
            if len(calls) < 3:
                raise http_error(429)
            return FakeResponse({"answers": {"write": {"noul": "0.9"}}})

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            score, _, _ = judge_jev.call_jev("k", "https://base", "m", {})
        self.assertEqual(score, 0.9)
        self.assertEqual(len(calls), 3)
        self.assertEqual(self.sleeps, [1.0, 2.0])

    def test_retry_wait_doubles_from_1_up_to_8(self):
        calls = []

        def fake_urlopen(req, timeout=None):
            calls.append(1)
            if len(calls) < 5:
                raise http_error(500)
            return FakeResponse({"answers": {"write": {"noul": "0.9"}}})

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            score, _, _ = judge_jev.call_jev("k", "https://base", "m", {})
        self.assertEqual(score, 0.9)
        self.assertEqual(len(calls), 5)
        self.assertEqual(self.sleeps, [1.0, 2.0, 4.0, 8.0])

    def test_retry_wait_is_capped_at_8(self):
        calls = []

        def fake_urlopen(req, timeout=None):
            calls.append(1)
            if len(calls) < 6:
                raise http_error(500)
            return FakeResponse({"answers": {"write": {"noul": "0.9"}}})

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            score, _, _ = judge_jev.call_jev("k", "https://base", "m", {}, attempts=6)
        self.assertEqual(score, 0.9)
        self.assertEqual(len(calls), 6)
        self.assertEqual(self.sleeps, [1.0, 2.0, 4.0, 8.0, 8.0])

    def test_every_retryable_status_is_retried(self):
        for code in (429, 500, 502, 503, 529):
            with self.subTest(code=code):
                self.sleeps = []
                calls = []

                def fake_urlopen(req, timeout=None, code=code, calls=calls):
                    calls.append(1)
                    if len(calls) == 1:
                        raise http_error(code)
                    return FakeResponse({"answers": {"write": {"noul": "0.8"}}})

                with mock.patch("urllib.request.urlopen", fake_urlopen):
                    score, _, _ = judge_jev.call_jev("k", "https://base", "m", {})
                self.assertEqual(score, 0.8)
                self.assertEqual(len(calls), 2)
                self.assertEqual(self.sleeps, [1.0])

    def test_non_retryable_error_raises_immediately(self):
        calls = []

        def fake_urlopen(req, timeout=None):
            calls.append(1)
            raise http_error(400)

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            with self.assertRaises(urllib.error.HTTPError):
                judge_jev.call_jev("k", "https://base", "m", {})
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.sleeps, [])


if __name__ == "__main__":
    unittest.main()
