import unittest

from state import REDACTED, state_from_decision

URL = "https://example.com/api/notes"
TOKEN = "3f9a1c7e5b2d4086a1e9c4f7b0d2635a"


def state(**fields):
    return state_from_decision({"url": URL, **fields})


class MethodAndHostTests(unittest.TestCase):
    def test_method_is_upper_cased(self):
        self.assertEqual(state(method="patch")["method"], "PATCH")

    def test_method_defaults_to_get(self):
        self.assertEqual(state()["method"], "GET")

    def test_host_is_the_lower_cased_hostname(self):
        self.assertEqual(state(url="https://API.Example.COM:8443/v1")["host"], "api.example.com")


class PathTests(unittest.TestCase):
    def test_redacts_token_segments_and_keeps_the_others(self):
        got = state(url=f"https://example.com/reset/{TOKEN}/confirm/")
        self.assertEqual(got["path"], f"/reset/{REDACTED}/confirm/")


class PathTemplateTests(unittest.TestCase):
    def test_removes_the_host_prefix_from_the_fingerprint(self):
        got = state(url="https://example.com/api/notes/42", fingerprint="POST example.com/api/notes/{id} json")
        self.assertEqual(got["pathTemplate"], "/api/notes/{id}")

    def test_uses_the_url_path_when_the_fingerprint_has_no_space(self):
        self.assertEqual(state(fingerprint="opaque")["pathTemplate"], "/api/notes")

    def test_is_empty_when_the_url_host_and_fingerprint_host_differ(self):
        # Today's behavior: len("www.example.com") characters are cut from "example.com/a", which is shorter.
        got = state(url="https://www.example.com/a", fingerprint="POST example.com/a json")
        self.assertEqual(got["pathTemplate"], "")

    def test_keeps_a_tail_of_a_longer_path_when_the_hosts_differ(self):
        got = state(url="https://www.example.com/api/notes", fingerprint="POST example.com/api/notes json")
        self.assertEqual(got["pathTemplate"], "/notes")


class QueryKeysTests(unittest.TestCase):
    def test_keys_are_sorted_and_unique(self):
        got = state(url=f"{URL}?h=1&g=1&f=1&e=1&d=1&c=1&b=1&a=1&b=2")
        self.assertEqual(got["queryKeys"], list("abcdefgh"))

    def test_a_key_with_a_blank_value_counts(self):
        self.assertEqual(state(url=f"{URL}?a=&a=1&z=2")["queryKeys"], ["a", "z"])
        self.assertEqual(state(url=f"{URL}?blank=")["queryKeys"], ["blank"])


class BodyTests(unittest.TestCase):
    FINGERPRINT = "POST example.com/api/notes shape-from-fingerprint"

    def test_body_shape_prefers_the_records_own(self):
        got = state(bodyShape="shape-from-record", fingerprint=self.FINGERPRINT)
        self.assertEqual(got["bodyShape"], "shape-from-record")

    def test_body_shape_falls_back_to_the_fingerprints_last_token(self):
        self.assertEqual(state(fingerprint=self.FINGERPRINT)["bodyShape"], "shape-from-fingerprint")

    def test_body_shape_is_none_without_either(self):
        self.assertIsNone(state()["bodyShape"])

    def test_body_preview_is_redacted(self):
        got = state(bodyPreview=f'{{"token": "{TOKEN}", "title": "hello"}}')
        self.assertEqual(got["bodyPreview"], f'{{"token": "{REDACTED}", "title": "hello"}}')

    def test_missing_body_preview_is_none(self):
        self.assertIsNone(state()["bodyPreview"])

    def test_body_truncated_is_false_even_if_the_record_says_otherwise(self):
        self.assertIs(state()["bodyTruncated"], False)
        self.assertIs(state(bodyTruncated=True)["bodyTruncated"], False)


class TriggeredByTests(unittest.TestCase):
    def test_maps_only_the_first_ui_action(self):
        actions = [
            {"type": "submit", "tag": "form", "name": "Save", "formMethod": "post"},
            {"type": "click", "tag": "a", "name": "Home", "formMethod": None},
        ]
        self.assertEqual(
            state(lastUiActions=actions)["triggeredBy"],
            {"type": "submit", "element": "form", "name": "Save", "formMethod": "post"},
        )

    def test_missing_optional_properties_are_none(self):
        self.assertEqual(
            state(lastUiActions=[{"type": "click"}])["triggeredBy"],
            {"type": "click", "element": None, "name": None, "formMethod": None},
        )

    def test_is_none_without_ui_actions(self):
        self.assertIsNone(state()["triggeredBy"])
        self.assertIsNone(state(lastUiActions=[])["triggeredBy"])


if __name__ == "__main__":
    unittest.main()
