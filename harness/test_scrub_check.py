"""Unit tests for the private-data scrub check helpers (harness/scrub_check.py).

All values are made up. Real-looking strings are assembled from pieces so this
file itself does not trip the scrub check it tests.
"""
import io
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import scrub_check


def param(name: str, value: str) -> str:
    return "?" + name + "=" + value


class PlaceholderTests(unittest.TestCase):
    def test_redacted_placeholders(self):
        for value in ["REDACTED", "REDACTEDXXXX", "REDACTED123XXX", "REDACT"]:
            with self.subTest(value=value):
                self.assertTrue(scrub_check.placeholder(value))

    def test_numeric_and_x_placeholders(self):
        for value in ["000000", "000123", "99999", "999999", "XXXXX"]:
            with self.subTest(value=value):
                self.assertTrue(scrub_check.placeholder(value))

    def test_template_and_uuid_placeholders(self):
        self.assertTrue(scrub_check.placeholder("{token}"))
        self.assertTrue(scrub_check.placeholder(
            "00000000-0000-4000-8000-" + "0" * 12))

    def test_synthetic_tokens(self):
        self.assertTrue(scrub_check.SYNTHETIC_TOKENS)
        for value in scrub_check.SYNTHETIC_TOKENS:
            with self.subTest(value=value):
                self.assertTrue(scrub_check.placeholder(value))

    def test_real_looking_values_are_not_placeholders(self):
        for value in ["AbC123xYz9", "a1b2c3d4e5f6", "hello-world-42"]:
            with self.subTest(value=value):
                self.assertFalse(scrub_check.placeholder(value))


class TokenHitsTests(unittest.TestCase):
    def test_real_looking_session_params_count(self):
        for name in ["fb_dtsg", "at", "session_id"]:
            with self.subTest(name=name):
                text = param(name, "AbC123xYz9QwErTy")
                self.assertEqual(scrub_check.token_hits(text, False, False), 1)

    def test_same_length_placeholders_do_not_count(self):
        for name in ["fb_dtsg", "at", "session_id"]:
            with self.subTest(name=name):
                text = param(name, "REDACTED" + "X" * 8)
                self.assertEqual(scrub_check.token_hits(text, False, False), 0)

    def test_google_api_key_counts(self):
        key = "AI" + "za" + "Sy" + "A" * 33
        self.assertEqual(scrub_check.token_hits(key, False, False), 1)

    def test_exempt_google_keys_do_not_count(self):
        redacted = "AI" + "za" + "SyREDACTED" + "X" * 25
        self.assertEqual(scrub_check.token_hits(redacted, False, False), 0)
        whatsapp = "AI" + "za" + "SyDR5yfaG7OG8sMTUj8kfQEb8T9pN8BM6Lk"
        self.assertEqual(scrub_check.token_hits(whatsapp, False, False), 0)

    def test_gmail_ids_only_when_recorded_or_vectors(self):
        text = "thread" + "-f:r" + "1" * 16
        self.assertEqual(scrub_check.token_hits(text, False, False), 0)
        self.assertEqual(scrub_check.token_hits(text, True, False), 1)
        self.assertEqual(scrub_check.token_hits(text, False, True), 1)

    def test_gmail_placeholder_id_never_counts(self):
        text = "msg" + "-a:r" + "9" * 14 + "12"
        self.assertEqual(scrub_check.token_hits(text, True, True), 0)

    def test_message_id_only_when_recorded_or_vectors(self):
        text = "<" + "a" * 24 + "@mail" + ".gmail>"
        self.assertEqual(scrub_check.token_hits(text, False, False), 0)
        self.assertEqual(scrub_check.token_hits(text, True, False), 1)
        self.assertEqual(scrub_check.token_hits(text, False, True), 1)

    def test_uuid_only_when_recorded(self):
        text = "123e4567-e89b-12d3-a456-" + "426614174000"
        self.assertEqual(scrub_check.token_hits(text, False, False), 0)
        self.assertEqual(scrub_check.token_hits(text, False, True), 0)
        self.assertEqual(scrub_check.token_hits(text, True, False), 1)

    def test_uuid_placeholder_never_counts(self):
        text = "00000000-0000-4000-8000-" + "0" * 12
        self.assertEqual(scrub_check.token_hits(text, True, True), 0)

    def test_fb_session_only_when_recorded_or_vectors(self):
        text = "web" + "SessionId" + '":"' + "abc123:def456:"
        self.assertEqual(scrub_check.token_hits(text, False, False), 0)
        self.assertEqual(scrub_check.token_hits(text, True, False), 1)
        self.assertEqual(scrub_check.token_hits(text, False, True), 1)

    def test_fb_session_placeholder_never_counts(self):
        text = "web" + "SessionId" + '":"' + "abc123:sess42:"
        self.assertEqual(scrub_check.token_hits(text, True, True), 0)

    def test_both_flags_do_not_double_count(self):
        gmail = "thread" + "-f:r" + "1" * 16
        self.assertEqual(scrub_check.token_hits(gmail, True, True), 1)
        uuid = "123e4567-e89b-12d3-a456-" + "426614174000"
        self.assertEqual(scrub_check.token_hits(uuid, True, True), 1)

    def test_synthetic_token_param_does_not_count(self):
        for value in scrub_check.SYNTHETIC_TOKENS:
            with self.subTest(value=value):
                text = param("session_id", value)
                self.assertEqual(scrub_check.token_hits(text, True, True), 0)

    def test_mixed_hits_add_up(self):
        text = param("at", "AbC123xYz9QwErTy") + "&" + param("fb_dtsg", "REDACTED" + "X" * 8)[1:]
        self.assertEqual(scrub_check.token_hits(text, False, False), 1)

    def test_plain_synthetic_value_stays_clean(self):
        text = "hello world, this is a made-up example with no identifiers"
        self.assertEqual(scrub_check.token_hits(text, True, True), 0)


class ReadTextFileTests(unittest.TestCase):
    """A file the check cannot decode must fail it. The encoding is explicit, so the platform's default can never
    decide which files get looked at, and a file that is not valid UTF-8 is reported instead of passed over."""

    def test_reads_utf8_under_a_non_utf8_platform_default(self):
        # the same file, read by a Python whose default encoding is ASCII: still UTF-8, still read.
        # The child compares against the file's own UTF-8 decoding, so no non-ASCII literal has to
        # travel through the command line or an ASCII stdout.
        with tempfile.TemporaryDirectory() as d:
            notes = pathlib.Path(d, "notes.md")
            notes.write_bytes("caf\u00e9\n".encode())
            here = str(pathlib.Path(__file__).resolve().parent)
            # the paths travel as arguments, not inside the command source: a checkout under a non-ASCII path would
            # otherwise reach the child as bytes its forced ASCII locale cannot decode, and the import would fail
            code = ("import pathlib, sys; sys.path.insert(0, sys.argv[1]); import scrub_check; "
                    "p = pathlib.Path(sys.argv[2]); "
                    "print(scrub_check.read_text_file(p) == p.read_bytes().decode('utf-8'))")
            env = dict(os.environ, LC_ALL="C", LANG="C", PYTHONUTF8="0")
            r = subprocess.run([sys.executable, "-c", code, here, str(notes)], capture_output=True, text=True, env=env)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(r.stdout.strip(), "True")

    def test_binary_file_has_no_text(self):
        with tempfile.TemporaryDirectory() as d:
            icon = pathlib.Path(d, "icon.png")
            icon.write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
            self.assertIsNone(scrub_check.read_text_file(icon))

    def test_main_flags_a_private_id_inside_a_utf16_file(self):
        # a UTF-16 file is full of NUL bytes, so it used to be counted as binary and passed over
        with tempfile.TemporaryDirectory() as d:
            capture = pathlib.Path(d, "capture.txt")
            capture.write_bytes('{"id": "secretuser42"}'.encode("utf-16"))
            with mock.patch.object(scrub_check, "ROOT", pathlib.Path(d)), \
                    mock.patch.object(scrub_check, "publishable", return_value=[capture]), \
                    mock.patch.object(scrub_check, "private_ids", return_value=["secretuser42"]), \
                    redirect_stdout(io.StringIO()) as out:
                self.assertEqual(scrub_check.main(), 1)
            self.assertIn("need scrubbing", out.getvalue())

    def test_env_ids_read_under_a_non_utf8_platform_default(self):
        # the .env is read with the same reader: a non-ASCII id in it must be found, not raise
        with tempfile.TemporaryDirectory() as d:
            env_text = "ONLYREAD_PRIVATE_IDS=caf" + chr(0xE9) + "42\n"
            (pathlib.Path(d) / ".env").write_bytes(env_text.encode())
            here = str(pathlib.Path(__file__).resolve().parent)
            # same reason as above: the checkout and the temp directory go in as arguments
            code = ("import pathlib, sys; sys.path.insert(0, sys.argv[1]); import scrub_check; "
                    "scrub_check.ROOT = pathlib.Path(sys.argv[2]); "
                    "print(scrub_check.private_ids() == ['caf' + chr(0xE9) + '42'])")
            env = dict(os.environ, LC_ALL="C", LANG="C", PYTHONUTF8="0")
            env.pop("ONLYREAD_PRIVATE_IDS", None)
            r = subprocess.run([sys.executable, "-c", code, here, d], capture_output=True, text=True, env=env)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(r.stdout.strip(), "True")

    def test_env_ids_read_from_a_cr_only_file(self):
        # a .env saved with CR line endings puts the assignment on the second line; splitting on LF alone read it as
        # one line that starts with "#", so the list came back empty and the check printed clean with nothing to find
        with tempfile.TemporaryDirectory() as d:
            (pathlib.Path(d) / ".env").write_bytes(b"# local config\rONLYREAD_PRIVATE_IDS=secretuser42\r")
            with mock.patch.object(scrub_check, "ROOT", pathlib.Path(d)), \
                    mock.patch.dict(os.environ, {"ONLYREAD_PRIVATE_IDS": ""}):
                self.assertEqual(scrub_check.private_ids(), ["secretuser42"])

    def test_env_ids_read_from_a_crlf_file(self):
        with tempfile.TemporaryDirectory() as d:
            (pathlib.Path(d) / ".env").write_bytes(b"# local config\r\nONLYREAD_PRIVATE_IDS=secretuser42\r\n")
            with mock.patch.object(scrub_check, "ROOT", pathlib.Path(d)), \
                    mock.patch.dict(os.environ, {"ONLYREAD_PRIVATE_IDS": ""}):
                self.assertEqual(scrub_check.private_ids(), ["secretuser42"])

    def test_env_var_holding_a_line_break_is_refused(self):
        # "x\rmore=1\r" used to come back as the single id "x\rmore=1", a wrong string searched for in silence:
        # an id is one line, so a list that spans lines fails the check instead of passing it
        with mock.patch.dict(os.environ, {"ONLYREAD_PRIVATE_IDS": "x\rmore=1\r"}), \
                mock.patch.object(scrub_check, "ROOT", pathlib.Path(tempfile.mkdtemp())), \
                redirect_stdout(io.StringIO()) as out:
            self.assertEqual(scrub_check.main(), 1)
        printed = out.getvalue()
        self.assertIn("line break", printed)
        self.assertNotIn("clean", printed)

    def test_main_flags_a_private_id_inside_a_utf32_file(self):
        # a UTF-32LE mark starts with the UTF-16LE one: read as UTF-16 the text keeps a NUL between characters and
        # nothing matches, so this has to be decoded as UTF-32
        with tempfile.TemporaryDirectory() as d:
            capture = pathlib.Path(d, "capture.txt")
            capture.write_bytes('{"id": "secretuser42"}'.encode("utf-32"))
            with mock.patch.object(scrub_check, "ROOT", pathlib.Path(d)), \
                    mock.patch.object(scrub_check, "publishable", return_value=[capture]), \
                    mock.patch.object(scrub_check, "private_ids", return_value=["secretuser42"]), \
                    redirect_stdout(io.StringIO()) as out:
                self.assertEqual(scrub_check.main(), 1)
            self.assertIn("need scrubbing", out.getvalue())

    def test_main_flags_a_private_id_in_a_truncated_utf16_file(self):
        # a byte-order mark declares the file text: it is decoded with replacement characters and still scanned, so
        # the id inside a truncated file is caught instead of the file being skipped as binary
        with tempfile.TemporaryDirectory() as d:
            capture = pathlib.Path(d, "capture.txt")
            capture.write_bytes('{"id": "secretuser42"}'.encode("utf-16") + b"\x00")   # odd length: not decodable
            with mock.patch.object(scrub_check, "ROOT", pathlib.Path(d)), \
                    mock.patch.object(scrub_check, "publishable", return_value=[capture]), \
                    mock.patch.object(scrub_check, "private_ids", return_value=["secretuser42"]), \
                    redirect_stdout(io.StringIO()) as out:
                self.assertEqual(scrub_check.main(), 1)
            self.assertIn("capture.txt", out.getvalue())
            self.assertIn("need scrubbing", out.getvalue())

    def test_a_binary_that_starts_with_a_mark_is_not_a_false_red(self):
        # a real binary whose first two bytes happen to be a mark decodes to junk and is scanned; with no id in it
        # the tree is still clean, so the gate does not go red for a file that is not text
        with tempfile.TemporaryDirectory() as d:
            blob = pathlib.Path(d, "blob.bin")
            blob.write_bytes(b"\xff\xfe" + bytes(range(256)))
            with mock.patch.object(scrub_check, "ROOT", pathlib.Path(d)), \
                    mock.patch.object(scrub_check, "publishable", return_value=[blob]), \
                    mock.patch.object(scrub_check, "private_ids", return_value=[]), \
                    redirect_stdout(io.StringIO()) as out:
                self.assertEqual(scrub_check.main(), 0)
            self.assertIn("clean", out.getvalue())

    def test_main_fails_when_env_cannot_be_read(self):
        # .env carries the identifier list: one that exists and cannot be read leaves the list unknown, so the
        # check must fail instead of reporting clean on the API keys alone
        cases = {
            "utf-16 without a mark": "ONLYREAD_PRIVATE_IDS=councilcase7\n".encode("utf-16-le"),
            "latin-1": b"ONLYREAD_PRIVATE_IDS=caf\xe942\n",
        }
        for name, data in cases.items():
            with self.subTest(name), tempfile.TemporaryDirectory() as d:
                (pathlib.Path(d) / ".env").write_bytes(data)
                with mock.patch.object(scrub_check, "ROOT", pathlib.Path(d)), \
                        mock.patch.object(scrub_check, "publishable", return_value=[]), \
                        mock.patch.dict(os.environ, {"ONLYREAD_PRIVATE_IDS": ""}), \
                        redirect_stdout(io.StringIO()) as out:
                    self.assertEqual(scrub_check.main(), 1)
                self.assertIn(".env", out.getvalue())

    def test_main_fails_when_env_only_decodes_with_replacement(self):
        # the list itself must be exact: a replacement character inside an id would be searched for as the wrong
        # string, find nothing, and call the tree clean without the identifier ever being looked for
        with tempfile.TemporaryDirectory() as d:
            (pathlib.Path(d) / ".env").write_bytes(b"\xef\xbb\xbfONLYREAD_PRIVATE_IDS=caf\xe942\n")
            with mock.patch.object(scrub_check, "ROOT", pathlib.Path(d)), \
                    mock.patch.object(scrub_check, "publishable", return_value=[]), \
                    mock.patch.dict(os.environ, {"ONLYREAD_PRIVATE_IDS": ""}), \
                    redirect_stdout(io.StringIO()) as out:
                self.assertEqual(scrub_check.main(), 1)
            printed = out.getvalue()
            self.assertIn(".env", printed)
            self.assertNotIn("clean", printed)

    def test_main_without_an_env_is_clean(self):
        with tempfile.TemporaryDirectory() as d:
            with mock.patch.object(scrub_check, "ROOT", pathlib.Path(d)), \
                    mock.patch.object(scrub_check, "publishable", return_value=[]), \
                    mock.patch.dict(os.environ, {"ONLYREAD_PRIVATE_IDS": ""}), \
                    redirect_stdout(io.StringIO()) as out:
                self.assertEqual(scrub_check.main(), 0)
            self.assertIn("ONLYREAD_PRIVATE_IDS is not set", out.getvalue())

    def test_main_fails_on_a_text_file_it_cannot_decode(self):
        # b"\xff\xfe" is not UTF-8 and has no NUL byte: a text file this check cannot read
        with tempfile.TemporaryDirectory() as d:
            capture = pathlib.Path(d, "capture.txt")
            capture.write_bytes(b"id: 12345 \xff\xfe\n")
            with mock.patch.object(scrub_check, "ROOT", pathlib.Path(d)), \
                    mock.patch.object(scrub_check, "publishable", return_value=[capture]), \
                    mock.patch.object(scrub_check, "private_ids", return_value=[]), \
                    redirect_stdout(io.StringIO()) as out:
                self.assertEqual(scrub_check.main(), 1)
            self.assertIn("could not be read", out.getvalue())

    def test_main_is_clean_when_every_file_reads(self):
        with tempfile.TemporaryDirectory() as d:
            notes = pathlib.Path(d, "notes.md")
            notes.write_bytes("café\n".encode())
            with mock.patch.object(scrub_check, "ROOT", pathlib.Path(d)), \
                    mock.patch.object(scrub_check, "publishable", return_value=[notes]), \
                    mock.patch.object(scrub_check, "private_ids", return_value=[]), \
                    redirect_stdout(io.StringIO()) as out:
                self.assertEqual(scrub_check.main(), 0)
            self.assertIn("clean", out.getvalue())


if __name__ == "__main__":
    unittest.main()
