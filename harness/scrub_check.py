"""Fail if publishable files (what git would commit) contain API keys or known account identifiers.

    python3 harness/scrub_check.py            # exit 1 and list offending files

Identifiers come from ONLYREAD_PRIVATE_IDS in .env (comma-separated: emails, numeric account ids,
profile slugs, names), so the list itself is never committed. The domain of each private email is checked
on its own too (a workspace name turns up in calendar and label names without the address), and so is any
LinkedIn profile URN that is not the test placeholder (ACoAAA000…TEST01), and any WhatsApp user or group id.
Session and CSRF tokens (fb_dtsg, lsd, Google's at/SID/gsessionid, …), Google API keys, and in recorded data real-looking
UUIDs and Gmail ids, are flagged unless they are same-length placeholders.
Each identifier is also looked for URL-encoded and base64-encoded (at all three byte alignments, standard and
URL-safe alphabets), since sites carry account ids inside base64 payloads (Calendar's cid, Facebook's node ids).

Files are read as text whatever the platform's default encoding is, and a byte-order mark decides the encoding:
UTF-8, UTF-16 in either order, or UTF-32 in either order. A marked file is decoded with replacement characters where
its bytes are malformed, so a truncated or malformed file is still scanned and every id that survives the damage is
found; a cut that falls inside an id leaves the id broken, and nothing here can recover it.
A file with no mark that is not UTF-8 fails the check, because a privacy check that could not read a file cannot call
the tree clean. A file git would call binary (a NUL byte in the first 8000) has no text to check: it is skipped,
counted, and announced in the output, which is what usually happens to UTF-16 or UTF-32 written without a mark; one
whose bytes happen to be valid UTF-8 is read as the wrong text instead, and a mark is the only thing that prevents it.
`.env`, which carries the identifier list itself, is held to a stricter standard than a repo file: one that cannot be
read as text, or only decodes with replacement characters, fails the check, because a broken id would be searched for
as the wrong string and the tree called clean without it.
"""
from __future__ import annotations
import base64, os, pathlib, re, subprocess, sys, urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent.parent
KEY = re.compile(r"sk-or-v1-[A-Za-z0-9]{20,}|vck_[A-Za-z0-9]{20,}|sk-ant-[A-Za-z0-9_-]{20,}")
SKIP_DIRS = {"node_modules", ".git", "sessions", "test-results", "bundles", "output"}
SKIP_FILES = {".env", "package-lock.json"}
PUBLIC_MAIL = {"gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "proton.me"}
SYNTHETIC_URNS = {"ACoAAB1x2y3Z4a5b6C7d8E9f0"}   # made-up values in test vectors
# WhatsApp account identifiers: a user or group JID, or a group id on its own (also as it sits in a stanza's packed
# digits, which read as the same decimal string in hex). The test vectors use zeros.
WHATSAPP_ID = re.compile(r"\b(?!0+@)\d{6,20}@(?:s\.whatsapp\.net|c\.us|g\.us|lid)\b|120363(?!0{12})\d{12}")
# Session and CSRF tokens sites put in query strings and form or JSON bodies (Facebook, Google, LinkedIn). They log
# no one in without the cookies, but they are tied to the recording account's session: recordings carry
# same-length placeholders instead (REDACTED…X, or zeros for numeric ones).
TOKEN_PARAM = re.compile(r'(?:[?&;"]|^)(fb_dtsg|fb_dtsg_ag|lsd|jazoest|__hsi|__s|at|SID|gsessionid|secid|session_id)'
                         r'(?:=|\\?"\s*:\s*\\?")([^&"`\\\s{}]{5,})', re.M)
# WhatsApp's protocol token dictionary (extension/src/inpage/wap-tokens.json) carries one Google key of its own
GOOGLE_KEY = re.compile(r"AIza(?!SyREDACTED|SyDR5yfaG7OG8sMTUj8kfQEb8T9pN8BM6Lk)[0-9A-Za-z_-]{35}")
# Real-looking ids in recorded data (apps/): UUIDs other than the 00000000-0000-4000-8000-… placeholders, Gmail
# thread and message ids, Gmail Message-IDs, Facebook's web session id.
UUID = re.compile(r"(?!00000000-0000-4000-8000-)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
GMAIL_ID = re.compile(r"(?:thread|msg)-[af]:r-?(?!9{14})\d{15,20}")
MESSAGE_ID = re.compile(r"<(?!RE\W*DA)[^<>\"\\\s]{20,80}@mail\.gmail")
FB_SESSION = re.compile(r'webSessionId\W{1,8}[a-z0-9]{6}:(?!sess\d\d)[a-z0-9]{6}:')
SYNTHETIC_TOKENS = {"NAfw:15:1790589725", "NAcN8sZqk2bB0xYzQ1r4T7u%3A17%3A1712345678", "NAfy-token:12:1700000000", "25582", "AFoagUX1"}


def placeholder(v: str) -> bool:
    core = re.sub(r"%[0-9A-Fa-f]{2}|[^A-Za-z0-9]", "", v)
    return (v in SYNTHETIC_TOKENS or "{" in v or v.startswith("00000000-0000-4000-8000-")
            or bool(re.fullmatch(r"R(?:E(?:D(?:A(?:C(?:T(?:E(?:D\d*X*)?)?)?)?)?)?)?|0{2,}\d{0,3}|9{5,}\d?|X+", core)))


def token_hits(s: str, recorded: bool, vectors: bool) -> int:
    """recorded: apps/** (captured traffic). vectors: *.vectors.json (hand-written, but some started as captures)."""
    n = sum(1 for m in TOKEN_PARAM.finditer(s) if not placeholder(m.group(2))) + len(GOOGLE_KEY.findall(s))
    if recorded or vectors:
        n += len(GMAIL_ID.findall(s)) + len(MESSAGE_ID.findall(s)) + len(FB_SESSION.findall(s))
    if recorded:
        n += len(UUID.findall(s))
    return n


PROFILE_URN = re.compile(r"urn:li:(?:fsd_profile|fs_miniProfile|member):(?!ACoAAA0+TEST01)(?!ACoAAA0{7})(?!(?:" + "|".join(SYNTHETIC_URNS) + r")\b)[A-Za-z0-9_-]{8,}")


class UnreadableConfig(Exception):
    """`.env` names the identifiers and cannot be read as text, so there is no list to check against."""


def private_ids() -> list[str]:
    raw = os.environ.get("ONLYREAD_PRIVATE_IDS", "")
    env = ROOT / ".env"
    if not raw and env.exists():
        try:
            text = read_text_file(env)
        except (UnicodeDecodeError, OSError) as e:
            raise UnreadableConfig(f"{env} ({e})") from e
        if text is None:
            raise UnreadableConfig(f"{env} (binary, or UTF-16 without a byte-order mark)")
        if "\ufffd" in text:
            # replacement characters are good enough for scanning a repo file, never for the list itself: a broken
            # id would be searched for as the wrong string and the tree called clean without it
            raise UnreadableConfig(f"{env} (not valid text: it only decodes with replacement characters)")
        # A .env saved on Windows ends its lines with CRLF and one saved on an old Mac with CR: a line break is a
        # line break, so the assignment is read the same way whichever of the three wrote it.
        for line in re.split(r"\r\n|\r|\n", text):
            if line.startswith("ONLYREAD_PRIVATE_IDS="):
                raw = line.split("=", 1)[1]
    ids = [x.strip() for x in raw.split(",") if x.strip()]
    # An id is one line. A value that still holds a line break came from the environment rather than from a .env
    # line, and would be searched for as a fragment of the real id: refused, like a .env that cannot be read.
    if any("\r" in i or "\n" in i for i in ids):
        # the message names the variable and the reason, never the values: this output lands in CI logs
        raise UnreadableConfig("ONLYREAD_PRIVATE_IDS holds a line break inside the list")
    return ids


def encoded_forms(i: str) -> list[str]:
    """The URL-encoded form and the base64 runs that encode the identifier wherever it falls in a longer payload:
    with 0, 1 or 2 bytes before it, only the characters that depend on the identifier's bytes alone."""
    out = {urllib.parse.quote(i, safe=""), urllib.parse.quote(i)} - {i}
    b = i.encode()
    for k in range(3):
        enc = base64.b64encode(bytes(k) + b).decode()
        core = enc[-(-8 * k // 6):8 * (k + len(b)) // 6]
        if len(core) >= 8:
            out |= {core, core.replace("+", "-").replace("/", "_")}
    return sorted(out)


def read_text_file(p: pathlib.Path) -> str | None:
    """The file's text, or None for a binary file. The encoding comes from the byte-order mark when there is one and
    is UTF-8 otherwise, never from the platform, so the default can not decide which files get looked at. A marked
    file is decoded with replacement characters rather than skipped or failed, so a malformed one is still scanned;
    only a file with no mark is judged binary by its bytes."""
    raw = p.read_bytes()
    # Four bytes before two: a UTF-32LE mark starts with the UTF-16LE one, and read as UTF-16 it is text with a NUL
    # between every character, which no pattern here would match. Replacement characters keep a truncated or
    # malformed marked file scannable, so a private id inside it is still found.
    if raw[:4] in (b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff"):
        return raw.decode("utf-32", errors="replace")
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16", errors="replace")   # a mark says UTF-16: its text is text, however many NULs
    if raw[:3] == b"\xef\xbb\xbf":
        return raw.decode("utf-8-sig", errors="replace")
    if b"\0" in raw[:8000]:   # git's own text/binary heuristic
        return None
    return raw.decode("utf-8")


def publishable() -> list[pathlib.Path]:
    """Files git would commit: tracked, plus untracked ones not ignored. Ignored local data (recorded
    sessions, benchmark exports, downloaded datasets) is never published, so it is not checked."""
    out = subprocess.run(["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"], cwd=ROOT, capture_output=True, check=True).stdout
    return [ROOT / f for f in out.decode().split("\0") if f]


def main() -> int:
    try:
        ids = private_ids()
    except UnreadableConfig as e:
        print(f"cannot read the identifier list: {e}")
        print("the check cannot run without an exact list")
        return 1
    ids += sorted({i.split("@", 1)[1] for i in ids if "@" in i} - PUBLIC_MAIL)
    pat = re.compile("|".join(re.escape(i) for i in ids), re.I) if ids else None
    enc = sorted({f for i in ids for f in encoded_forms(i)})
    enc_pat = re.compile("|".join(re.escape(f) for f in enc)) if enc else None   # base64 is case-sensitive
    bad, unreadable, binary = [], [], 0
    for p in publishable():
        rel = p.relative_to(ROOT)
        if not p.is_file() or p.name in SKIP_FILES or SKIP_DIRS & set(rel.parts):
            continue
        try:
            s = read_text_file(p)
        except (UnicodeDecodeError, OSError) as e:
            unreadable.append(f"{rel} ({e})")   # a file the check cannot read must fail it, never pass it
            continue
        if s is None:
            binary += 1
            continue
        hits = token_hits(s, rel.parts[0] == "apps", rel.name.endswith(".vectors.json")) + len(KEY.findall(s)) + len(PROFILE_URN.findall(s)) + len(WHATSAPP_ID.findall(s)) + (len(pat.findall(s)) if pat else 0) + (len(enc_pat.findall(s)) if enc_pat else 0)
        if hits:
            bad.append((hits, str(p.relative_to(ROOT))))
    for n, f in sorted(bad, reverse=True):
        print(f"{n:5d} {f}")
    for f in unreadable:
        print(f"cannot read as text: {f}")
    if binary:
        print(f"note: {binary} binary file(s) not scanned (no text to check)")
    if not ids:
        print("note: ONLYREAD_PRIVATE_IDS is not set; only API keys were checked")
    if bad or unreadable:
        counts = []
        if bad:
            counts.append(f"{len(bad)} file(s) need scrubbing")
        if unreadable:
            counts.append(f"{len(unreadable)} file(s) could not be read as text")
        print(", ".join(counts))
        return 1
    print("clean")
    return 0


if __name__ == "__main__":
    sys.exit(main())
