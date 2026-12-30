#!/usr/bin/env python3
"""Tests for suites/next-frontier/cpu_burst_probe.py and results.json hygiene."""
import json
import re
import subprocess
import sys
import unittest
from pathlib import Path

SUITE_DIR = Path(__file__).resolve().parent
PROBE_PATH = SUITE_DIR / "cpu_burst_probe.py"
RESULTS_PATH = SUITE_DIR / "results.json"
README_PATH = SUITE_DIR / "README.md"
ROOT_README_PATH = SUITE_DIR.parent.parent / "README.md"

FORBIDDEN_PATTERNS = [
    ("em-dash", re.compile(r"\u2014")),
    ("raw IPv4 literal", re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")),
    ("staging URL", re.compile(r"https?://staging\.[a-z0-9.-]+", re.IGNORECASE)),
    ("service account", re.compile(r"gserviceaccount\.com", re.IGNORECASE)),
    ("internal milestone label", re.compile(r"\bM[1-6]\b")),
    ("legacy branding Apple Silicon", re.compile(r"apple\s+silicon", re.IGNORECASE)),
    ("excluded iOS Simulator claim", re.compile(r"ios\s+simulator", re.IGNORECASE)),
]


class NextFrontierSuiteTests(unittest.TestCase):
    def test_results_json_contains_real_staging_and_host_measurements(self) -> None:
        data = json.loads(RESULTS_PATH.read_text(encoding="utf-8"))
        self.assertEqual(data["suiteId"], "next-frontier")

        staging = data["stagingLiveBoxVerification"]
        self.assertEqual(staging["measuredAt"], "2026-12-27")
        self.assertEqual(staging["environment"], "grov staging control plane")
        self.assertEqual(staging["hostRuntime"], "grov box runtime 0.7.14")
        self.assertEqual(staging["directHttpsExecRttMs"], 14)

        tiers = staging["tiers"]
        self.assertEqual(tiers["default_2vcpu_4gib"]["guestVcpus"], 4)
        self.assertAlmostEqual(tiers["default_2vcpu_4gib"]["burst3s"]["scaleX"], 3.98, places=3)
        self.assertAlmostEqual(tiers["cpu1_2gib"]["burst3s"]["scaleX"], 3.971, places=3)
        self.assertEqual(len(tiers["cpu1_2gib"]["sustained15sProbe"]["windows"]), 5)
        self.assertAlmostEqual(tiers["cpu4_4gib"]["burst3s"]["scaleX"], 3.971, places=3)

        host = data["hostHardwareAndGpuSuite"]
        self.assertEqual(host["measuredAt"], "2026-12-25")
        self.assertAlmostEqual(host["cpuBurst3s"]["headlineScaleX"], 4.01, places=2)
        self.assertEqual(host["scramWarmEditToTest"]["udsMedianUs"], 269)
        self.assertEqual(host["nvidiaL4Gpu"]["checkpointMs"], 614)
        self.assertEqual(host["nvidiaL4Gpu"]["restoreMs"], 1832)
        self.assertEqual(host["nvidiaL4Gpu"]["verificationErrors"], 0)
        self.assertIn("note", tiers["cpu1_2gib"]["sustained15sProbe"])

    def test_hygiene_across_next_frontier_and_root_readme(self) -> None:
        for path in (PROBE_PATH, RESULTS_PATH, README_PATH):
            text = path.read_text(encoding="utf-8")
            for label, pattern in FORBIDDEN_PATTERNS:
                self.assertIsNone(
                    pattern.search(text),
                    f"{path.name} leaked forbidden pattern: {label}",
                )

        root_text = ROOT_README_PATH.read_text(encoding="utf-8")
        for label, pattern in FORBIDDEN_PATTERNS:
            if label == "excluded iOS Simulator claim":
                continue
            self.assertIsNone(
                pattern.search(root_text),
                f"README.md leaked forbidden pattern: {label}",
            )

    def test_cpu_burst_probe_smoke_and_subsecond_labels(self) -> None:
        res = subprocess.run(
            [
                sys.executable,
                str(PROBE_PATH),
                "--duration",
                "0.05",
                "--sustained-windows",
                "2",
                "--json",
            ],
            check=True,
            capture_output=True,
            text=True,
        )
        report = json.loads(res.stdout)
        self.assertGreaterEqual(report["nproc"], 1)
        self.assertGreater(report["workers1"], 0)
        self.assertGreater(report["workers4"], 0)
        self.assertGreater(report["scaleX"], 0.0)
        windows = report["sustainedWindows"]
        self.assertEqual(len(windows), 2)
        self.assertEqual(windows[0]["window"], "0-0.05s")
        self.assertEqual(windows[1]["window"], "0.05-0.1s")
        self.assertEqual(windows[0]["workers4"], report["workers4"])

    def test_cpu_burst_probe_rejects_invalid_cli_args(self) -> None:
        invalid_cases = [
            ["--duration", "0"],
            ["--duration", "-1"],
            ["--duration", "nan"],
            ["--duration", "inf"],
            ["--sustained-windows", "-1"],
        ]
        for flags in invalid_cases:
            res = subprocess.run(
                [sys.executable, str(PROBE_PATH), *flags],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(res.returncode, 0, f"Expected non-zero exit for {flags}")


if __name__ == "__main__":
    unittest.main()
