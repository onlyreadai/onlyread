"""Check build_site.py text builders and check() without running query_schema.py or touching the repo."""
import io
import json
import pathlib
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent / "site"))
import build_site


class BuildSiteTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.root = pathlib.Path(tmp)
        self.enterContext(mock.patch.object(build_site, "ROOT", self.root))

    def add_app(self, app, *, site_meta=None, policy=None, cache=None, coverage=None, how_it_works=None):
        src = self.root / "apps" / app
        src.mkdir(parents=True, exist_ok=True)
        if site_meta is not None:
            (src / "site.json").write_text(json.dumps(site_meta) + "\n", encoding="utf-8")
        if policy is not None:
            (src / "policy.json").write_text(json.dumps(policy) + "\n", encoding="utf-8")
        if cache is not None:
            (src / "cache.json").write_text(json.dumps(cache) + "\n", encoding="utf-8")
        if coverage is not None:
            (src / "coverage.json").write_text(json.dumps(coverage) + "\n", encoding="utf-8")
        if how_it_works is not None:
            (src / "how-it-works.md").write_text(how_it_works, encoding="utf-8")
        return src

    def write_expected_outputs(self, sites):
        profiles_dir = self.root / "extension" / "policy" / "sites"
        profiles_dir.mkdir(parents=True, exist_ok=True)
        for app in sites:
            src, site_meta, pol, cache, coverage = build_site.load_inputs(app)
            name = site_meta.get("name", app.title())
            profile = build_site.build_profile(app, name, site_meta, pol, cache, coverage)
            (profiles_dir / f"{app}.json").write_text(json.dumps(profile, indent=1) + "\n", encoding="utf-8")
            (src / "README.md").write_text(build_site.readme(app, name, profile, src, site_meta, coverage), encoding="utf-8")
        registry = self.root / "extension" / "src" / "background" / "sites.generated.ts"
        registry.parent.mkdir(parents=True, exist_ok=True)
        registry.write_text(build_site.registry_text(), encoding="utf-8")
        sites_doc = self.root / "docs" / "SITES.md"
        sites_doc.parent.mkdir(parents=True, exist_ok=True)
        sites_doc.write_text(build_site.sites_doc(), encoding="utf-8")

    def snapshot_tree(self):
        return {
            str(path.relative_to(self.root)): path.read_bytes()
            for path in sorted(self.root.rglob("*"))
            if path.is_file()
        }

    def test_build_profile_keeps_domains_blocked_get_paths_and_filters_cache(self):
        pol = {
            "targetDomains": ["app.example.test", "api.example.test"],
            "blockedGetPaths": ["/api/logout", "/api/delete"],
        }
        cache = {
            "GET api.example.test/items": {
                "verdict": "read",
                "pWrite": 0.02,
                "note": "lists items",
                "extra": "dropped",
            },
        }
        site_meta = {"verified": False, "description": "Example app profile."}
        coverage = {"outOfScope": ["Export CSV"]}

        profile = build_site.build_profile("example", "Example", site_meta, pol, cache, coverage)

        self.assertEqual(profile["id"], "example")
        self.assertEqual(profile["name"], "Example")
        self.assertEqual(profile["domains"], ["app.example.test", "api.example.test"])
        self.assertEqual(profile["blockedGetPaths"], ["/api/logout", "/api/delete"])
        self.assertFalse(profile["verified"])
        self.assertEqual(profile["description"], "Example app profile.")
        self.assertEqual(profile["outOfScope"], ["Export CSV"])
        self.assertNotIn("socketGuard", profile)
        self.assertEqual(profile["cache"], {
            "GET api.example.test/items": {
                "verdict": "read",
                "pWrite": 0.02,
                "note": "lists items",
            },
        })

        minimal = build_site.build_profile("example", "Example", {}, {"targetDomains": ["example.test"]}, {}, None)
        self.assertEqual(minimal["blockedGetPaths"], [])
        self.assertNotIn("outOfScope", minimal)

    def test_readme_uses_coverage_bullets_and_handles_missing_how_it_works(self):
        src = self.add_app(
            "example",
            site_meta={"name": "Example", "description": "Read items safely."},
            policy={"targetDomains": ["example.test", "api.example.test"]},
            coverage={
                "passes": ["Read inbox", "Search items"],
                "refused": ["Delete item", "Archive item (implicit)"],
                "untested": ["Export archive"],
                "leakCheck": True,
            },
        )
        _, site_meta, pol, cache, coverage = build_site.load_inputs("example")
        profile = build_site.build_profile("example", "Example", site_meta, pol, cache, coverage)

        text = build_site.readme("example", "Example", profile, src, site_meta, coverage)

        self.assertTrue(text.startswith("# Example\n\nRead items safely.\n\nDomains: `example.test`, `api.example.test`"))
        self.assertIn("## Tested\n\nReads that work with OnlyRead on:\n\n- Read inbox\n- Search items", text)
        self.assertIn(
            "Writes that are refused (implicit ones are writes the page makes on its own):\n\n"
            "- Delete item\n- Archive item (implicit)",
            text,
        )
        self.assertIn("## How it was verified", text)
        self.assertIn("passed the leak check", text)
        self.assertIn("`python3 harness/site/build_site.py example`.", text)
        self.assertNotIn("Export archive", text)
        self.assertTrue(text.endswith("\n"))

    def test_readme_includes_domains_note_and_how_it_works(self):
        src = self.add_app(
            "example",
            site_meta={"name": "Example", "description": "Desc.", "domainsNote": "Extra host serves reads."},
            policy={"targetDomains": ["example.test"]},
            coverage={"passes": ["Read feed"]},
            how_it_works="## How it works\n\nCustom socket filter.\n\n",
        )
        _, site_meta, pol, cache, coverage = build_site.load_inputs("example")
        profile = build_site.build_profile("example", "Example", site_meta, pol, cache, coverage)

        text = build_site.readme("example", "Example", profile, src, site_meta, coverage)

        self.assertIn("Extra host serves reads.", text)
        self.assertIn("## How it works\n\nCustom socket filter.", text)

    def test_sites_doc_order_sections_and_exclusions(self):
        self.add_app(
            "linear",
            site_meta={"name": "Linear"},
            policy={"targetDomains": ["linear.app"]},
            coverage={
                "passes": ["Read issues"],
                "refused": ["Update issue"],
                "untested": ["Create webhook"],
                "outOfScope": ["Desktop app"],
            },
        )
        self.add_app(
            "gmail",
            site_meta={"name": "Gmail"},
            policy={"targetDomains": ["mail.google.com"]},
            coverage={"passes": ["Read mail"]},
        )
        self.add_app(
            "zebra",
            site_meta={"name": "Zebra"},
            policy={"targetDomains": ["zebra.test"]},
            coverage={"refused": ["Delete record"]},
        )
        self.add_app(
            "alpha",
            site_meta={"name": "Alpha"},
            policy={"targetDomains": ["alpha.test"]},
            coverage={"passes": ["Read dashboard"]},
        )
        self.add_app(
            "no-coverage",
            site_meta={"name": "No Coverage"},
            policy={"targetDomains": ["nocov.test"]},
        )
        self.add_app(
            "empty-coverage",
            site_meta={"name": "Empty Coverage"},
            policy={"targetDomains": ["empty.test"]},
            coverage={"passes": [], "refused": [], "untested": ["Not run yet"]},
        )
        self.add_app(
            "no-meta",
            policy={"targetDomains": ["nometa.test"]},
            coverage={"passes": ["Read item"]},
        )

        doc = build_site.sites_doc()
        headings = [line for line in doc.splitlines() if line.startswith("## ")]

        self.assertEqual(headings, ["## Gmail", "## Linear", "## Alpha", "## No-Meta", "## Zebra"])
        self.assertIn(
            "## Linear\n\n### Reads that work\n\n- Read issues\n\n### Writes refused\n\n- Update issue\n\n"
            "### Not yet tested\n\n- Create webhook\n\n### Out of scope\n\n- Desktop app",
            doc,
        )
        self.assertNotIn("No Coverage", doc)
        self.assertNotIn("Empty Coverage", doc)
        self.assertEqual(build_site.discover_sites(), ["gmail", "linear", "alpha", "empty-coverage", "zebra"])

    def test_check_passes_without_modifying_files(self):
        self.add_app(
            "gmail",
            site_meta={"name": "Gmail"},
            policy={"targetDomains": ["mail.google.com"]},
            coverage={"passes": ["Read mail"], "refused": ["Send mail"]},
        )
        self.add_app(
            "custom-app",
            site_meta={"name": "Custom App"},
            policy={"targetDomains": ["custom.test"]},
            coverage={"passes": ["Read home"]},
        )
        sites = ["gmail", "custom-app"]
        self.write_expected_outputs(sites)
        before = self.snapshot_tree()

        buf = io.StringIO()
        with redirect_stdout(buf):
            code = build_site.check(sites)

        self.assertEqual(code, 0)
        self.assertIn("check passed: generated site files are up to date (2 sites)", buf.getvalue())
        self.assertEqual(self.snapshot_tree(), before)

    def test_check_reports_drifted_and_missing_files(self):
        self.add_app(
            "example",
            site_meta={"name": "Example", "description": "Read only."},
            policy={"targetDomains": ["example.test"]},
            coverage={"passes": ["Read page"], "refused": ["Edit page"]},
        )
        cases = [
            ("apps/example/README.md", "edit"),
            ("extension/policy/sites/example.json", "edit"),
            ("docs/SITES.md", "edit"),
            ("extension/src/background/sites.generated.ts", "delete"),
        ]
        for rel, mode in cases:
            with self.subTest(rel=rel, mode=mode):
                self.write_expected_outputs(["example"])
                target = self.root / rel
                if mode == "edit":
                    target.write_text(target.read_text(encoding="utf-8") + "drift\n", encoding="utf-8")
                else:
                    target.unlink()
                before = self.snapshot_tree()

                buf = io.StringIO()
                with redirect_stdout(buf):
                    code = build_site.check(["example"])

                self.assertEqual(code, 1)
                self.assertEqual(buf.getvalue().splitlines(), [f"out of date: {rel}"])
                self.assertEqual(self.snapshot_tree(), before)


if __name__ == "__main__":
    unittest.main()
