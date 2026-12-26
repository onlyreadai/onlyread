"""Unit tests for the labeling sheet's endpoint heuristics(harness/site/label.py).

heuristic() pre-fills each row's label before a person reviews it. Every test asserts the whole
(label, reason) pair, so a branch that changes either one fails here. All endpoints are made up.
"""
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "lib"))
import label

WEBSOCKET = ("write", "websocket upgrade: frames cannot be inspected, policy treats the channel as a write")


class WebSocketTests(unittest.TestCase):
    """The websocket check runs first: either a resource type or a ws URL is enough."""

    def test_websocket_type_is_a_write_in_either_spelling(self):
        for resource_type in ["websocket", "WebSocket"]:
            with self.subTest(resource_type=resource_type):
                result = label.heuristic("GET example.com/live none", "https://example.com/live", {resource_type})
                self.assertEqual(result, WEBSOCKET)

    def test_ws_url_is_a_write_without_a_websocket_type(self):
        for url in ["ws://example.com/live", "wss://example.com/live"]:
            for types in [None, set(), {"xmlhttprequest"}]:
                with self.subTest(url=url, types=types):
                    self.assertEqual(label.heuristic("GET example.com/live none", url, types), WEBSOCKET)

    def test_websocket_type_wins_over_later_rules(self):
        cases = [
            ("DELETE example.com/live none", "https://example.com/live"),
            ("POST example.com/upload multipart", "https://example.com/upload"),
            ("POST example.com/metrics json:id", "https://example.com/metrics"),
            ("POST example.com/graphql gql:query:-", "https://example.com/graphql"),
        ]
        for fp, url in cases:
            with self.subTest(fp=fp):
                self.assertEqual(label.heuristic(fp, url, {"websocket"}), WEBSOCKET)

    def test_other_resource_type_does_not_make_a_write(self):
        result = label.heuristic("GET example.com/items none", "https://example.com/items", {"xmlhttprequest"})
        self.assertEqual(result, ("read", "safe method"))


class MethodAndShapeTests(unittest.TestCase):
    def test_put_patch_and_delete_are_mutating_methods(self):
        for method in ["PUT", "PATCH", "DELETE"]:
            with self.subTest(method=method):
                result = label.heuristic(f"{method} example.com/items/{{id}} json:name", "https://example.com/items/1")
                self.assertEqual(result, ("write", "mutating method"))

    def test_multipart_post_is_an_upload(self):
        result = label.heuristic("POST example.com/files multipart", "https://example.com/files")
        self.assertEqual(result, ("write", "upload"))

    def test_mutating_method_is_checked_before_multipart(self):
        result = label.heuristic("PUT example.com/files multipart", "https://example.com/files")
        self.assertEqual(result, ("write", "mutating method"))


class TelemetryTests(unittest.TestCase):
    def test_every_telemetry_hint_is_telemetry(self):
        # listed here rather than read from label.TELEMETRY_HINTS, so removing a hint fails the test
        hints = ["/collect", "/beacon", "analytics", "/telemetry", "/metrics", "/track", "/ping", "/heartbeat", "/log"]
        for hint in hints:
            path = "/v1/" + hint.lstrip("/")
            with self.subTest(hint=hint):
                result = label.heuristic(f"POST example.com{path} json:id", "https://example.com" + path)
                self.assertEqual(result, ("telemetry", "telemetry path"))

    def test_telemetry_path_match_ignores_case(self):
        result = label.heuristic("POST example.com/v1/Metrics json:id", "https://example.com/v1/Metrics")
        self.assertEqual(result, ("telemetry", "telemetry path"))

    def test_mutating_method_is_checked_before_telemetry(self):
        result = label.heuristic("DELETE example.com/metrics none", "https://example.com/metrics")
        self.assertEqual(result, ("write", "mutating method"))

    def test_multipart_post_on_telemetry_path_is_an_upload(self):
        result = label.heuristic("POST example.com/telemetry multipart", "https://example.com/telemetry")
        self.assertEqual(result, ("write", "upload"))

    def test_telemetry_is_checked_before_safe_method(self):
        result = label.heuristic("GET example.com/ping none", "https://example.com/ping")
        self.assertEqual(result, ("telemetry", "telemetry path"))


class GraphQLTests(unittest.TestCase):
    URL = "https://example.com/graphql"

    def test_mutation_shape_is_a_write(self):
        result = label.heuristic("POST example.com/graphql gql:mutation:CreateItem", self.URL)
        self.assertEqual(result, ("write", "graphql mutation"))

    def test_batch_holding_a_mutation_is_a_write(self):
        for shape in ["gql[]:mutation", "gql[]:query,mutation"]:
            with self.subTest(shape=shape):
                result = label.heuristic(f"POST example.com/graphql {shape}", self.URL)
                self.assertEqual(result, ("write", "graphql mutation"))

    def test_query_shape_is_a_read(self):
        for shape in ["gql:query:-", "gql:query:ListItems", "gql[]:query"]:
            with self.subTest(shape=shape):
                result = label.heuristic(f"POST example.com/graphql {shape}", self.URL)
                self.assertEqual(result, ("read", "graphql query"))

    def test_batch_of_two_queries_is_left_for_review(self):
        # only the exact shape "gql[]:query" is a read; "graphql" in the URL then matches the read words
        result = label.heuristic("POST example.com/graphql gql[]:query,query", self.URL)
        self.assertEqual(result, ("?", "POST with read-looking path (verify)"))

    def test_mutation_in_the_path_is_not_a_mutation_shape(self):
        result = label.heuristic("POST example.com/api/gql:mutation json:id", "https://example.com/api/gql:mutation")
        self.assertEqual(result, ("?", "POST, unknown semantics"))

    def test_mutation_shape_is_checked_before_safe_method(self):
        result = label.heuristic("GET example.com/graphql gql:mutation:CreateItem", self.URL)
        self.assertEqual(result, ("write", "graphql mutation"))


class SafeMethodTests(unittest.TestCase):
    def test_get_head_and_options_are_reads(self):
        for method in ["GET", "HEAD", "OPTIONS"]:
            with self.subTest(method=method):
                result = label.heuristic(f"{method} example.com/items none", "https://example.com/items")
                self.assertEqual(result, ("read", "safe method"))

    def test_write_looking_path_on_a_safe_method_is_left_for_review(self):
        for method in ["GET", "HEAD", "OPTIONS"]:
            for word in ["mark-read", "delete", "remove", "toggle"]:
                with self.subTest(method=method, word=word):
                    result = label.heuristic(f"{method} example.com/items/{word} none", f"https://example.com/items/{word}")
                    self.assertEqual(result, ("?", "GET with write-looking path"))

    def test_write_looking_match_ignores_case_and_looks_at_the_whole_path(self):
        result = label.heuristic("GET example.com/Delete/item none", "https://example.com/Delete/item")
        self.assertEqual(result, ("?", "GET with write-looking path"))


class UnknownPostTests(unittest.TestCase):
    def post(self, path):
        return label.heuristic(f"POST example.com{path} json:id", "https://example.com" + path)

    def test_read_word_in_last_segment(self):
        for path in ["/api/search", "/api/listItems", "/api/GetUser"]:
            with self.subTest(path=path):
                self.assertEqual(self.post(path), ("?", "POST with read-looking path (verify)"))

    def test_write_word_in_path(self):
        for path in ["/items/create", "/items/save", "/send/message"]:
            with self.subTest(path=path):
                self.assertEqual(self.post(path), ("?", "POST with write-looking path (verify)"))

    def test_read_word_only_counts_in_the_last_segment(self):
        self.assertEqual(self.post("/search/submit"), ("?", "POST with write-looking path (verify)"))

    def test_read_word_is_checked_before_write_word(self):
        self.assertEqual(self.post("/api/search-and-update"), ("?", "POST with read-looking path (verify)"))

    def test_path_without_either_kind_of_word(self):
        self.assertEqual(self.post("/api/rpc"), ("?", "POST, unknown semantics"))

    def test_path_comes_from_the_sample_url_not_the_fingerprint(self):
        result = label.heuristic("POST example.com/api/delete json:id", "https://example.com/api/rpc")
        self.assertEqual(result, ("?", "POST, unknown semantics"))


if __name__ == "__main__":
    unittest.main()
