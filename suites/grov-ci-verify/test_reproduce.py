#!/usr/bin/env python3
"""Regression tests for suites/grov-ci-verify/reproduce.py (SCRAM-07)."""
import importlib.util
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPRODUCE_PATH = Path(__file__).resolve().with_name("reproduce.py")
SPEC = importlib.util.spec_from_file_location("grov_ci_verify_reproduce", REPRODUCE_PATH)
assert SPEC is not None and SPEC.loader is not None
reproduce = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(reproduce)


def _git(cwd: Path, *args: str) -> str:
    res = subprocess.run(
        ["git", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    )
    return res.stdout.strip()


def _commit_file(repo: Path, rel_path: str, content: str, msg: str) -> str:
    target = repo / rel_path
    target.write_text(content, encoding="utf-8")
    _git(repo, "add", rel_path)
    _git(
        repo,
        "-c",
        "commit.gpgsign=false",
        "-c",
        "user.name=Test User",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        msg,
    )
    return _git(repo, "rev-parse", "HEAD")


class ValidateShaTests(unittest.TestCase):
    def test_accepts_valid_40_and_64_hex_shas_normalized_lowercase(self) -> None:
        sha1_upper = "0126B8A38EF4D968E293A402CE45AF5A6D03EFE5"
        sha256_upper = "A" * 64
        self.assertEqual(reproduce.validate_sha(sha1_upper, "repo"), sha1_upper.lower())
        self.assertEqual(reproduce.validate_sha(sha256_upper, "repo"), sha256_upper.lower())

    def test_all_configured_repos_have_valid_shas(self) -> None:
        for name, _url, sha, _target in reproduce.REPOS:
            with self.subTest(repo=name):
                self.assertEqual(reproduce.validate_sha(sha, name), sha.lower())

    def test_rejects_invalid_and_flag_injection_shas(self) -> None:
        invalid_inputs = [
            "",
            None,
            12345,
            "0" * 39,
            "0" * 41,
            "0" * 63,
            "0" * 65,
            "g" * 40,
            ("a" * 40) + "\n",
            " " + ("a" * 40),
            "--upload-pack=evil",
            "--output=/tmp/pwned",
            "-c",
            "-",
            f"-{'a' * 39}",
            "deadbeef;rm -rf /",
        ]
        for bad in invalid_inputs:
            with self.subTest(sha=bad):
                with self.assertRaises(ValueError):
                    reproduce.validate_sha(bad, "test/repo")  # type: ignore[arg-type]


class EnsureRepoPinnedTests(unittest.TestCase):
    def _create_upstream_repo(self, root: Path) -> tuple[str, str, str, str]:
        upstream = root / "upstream"
        upstream.mkdir()
        _git(upstream, "init", "-b", "main")
        c1 = _commit_file(upstream, "README.md", "v1\n", "commit 1")
        c2 = _commit_file(upstream, "README.md", "v2\n", "commit 2")
        _git(upstream, "checkout", "-b", "side-branch", c1)
        c3 = _commit_file(upstream, "SIDE.txt", "side\n", "commit 3 on side branch")
        _git(upstream, "checkout", "main")
        return upstream.as_uri(), c1, c2, c3

    def test_pins_older_commit_on_fresh_clone_and_switches_existing_clone(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            url, c1, c2, c3 = self._create_upstream_repo(root)
            clone_dir = root / "checkout"

            # Fresh shallow clone must check out pinned older commit c1, not floating HEAD c2.
            pinned = reproduce.ensure_repo_pinned(clone_dir, url, c1.upper(), name="test/repo")
            self.assertEqual(pinned, c1.lower())
            self.assertEqual(_git(clone_dir, "rev-parse", "HEAD"), c1.lower())
            self.assertEqual((clone_dir / "README.md").read_text(encoding="utf-8"), "v1\n")

            # Re-pinning an existing clone to floating c2 and then side-branch commit c3 works.
            self.assertEqual(reproduce.ensure_repo_pinned(clone_dir, url, c2, name="test/repo"), c2.lower())
            self.assertEqual(_git(clone_dir, "rev-parse", "HEAD"), c2.lower())
            self.assertEqual(reproduce.ensure_repo_pinned(clone_dir, url, c3, name="test/repo"), c3.lower())
            self.assertEqual(_git(clone_dir, "rev-parse", "HEAD"), c3.lower())
            self.assertEqual((clone_dir / "SIDE.txt").read_text(encoding="utf-8"), "side\n")

    def test_rejects_flag_sha_without_cloning(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            url, _c1, _c2, _c3 = self._create_upstream_repo(root)
            clone_dir = root / "never-cloned"
            with self.assertRaises(ValueError):
                reproduce.ensure_repo_pinned(clone_dir, url, "--upload-pack=/bin/sh", name="bad/repo")
            self.assertFalse(clone_dir.exists())

    def test_fails_when_pinned_commit_does_not_exist(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            url, _c1, _c2, _c3 = self._create_upstream_repo(root)
            clone_dir = root / "missing-commit"
            missing_sha = "f" * 40
            with self.assertRaises(subprocess.CalledProcessError):
                reproduce.ensure_repo_pinned(clone_dir, url, missing_sha, name="missing/repo")

    def test_raises_runtime_error_on_head_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            clone_dir = root / "existing"
            clone_dir.mkdir()
            expected_sha = "a" * 40
            wrong_sha = "b" * 40
            repo_url = "https://example.invalid/repo.git"

            def fake_run(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
                if "--show-toplevel" in cmd:
                    return subprocess.CompletedProcess(cmd, 0, stdout=f"{clone_dir}\n", stderr="")
                if "remote" in cmd and "get-url" in cmd:
                    return subprocess.CompletedProcess(cmd, 0, stdout=f"{repo_url}\n", stderr="")
                if "status" in cmd and "--porcelain" in cmd:
                    return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")
                if "cat-file" in cmd:
                    return subprocess.CompletedProcess(cmd, 0)
                if "checkout" in cmd:
                    return subprocess.CompletedProcess(cmd, 0)
                if "rev-parse" in cmd and "HEAD" in cmd:
                    return subprocess.CompletedProcess(cmd, 0, stdout=f"{wrong_sha}\n", stderr="")
                raise AssertionError(f"Unexpected command: {cmd}")

            with mock.patch.object(reproduce.subprocess, "run", side_effect=fake_run):
                with self.assertRaisesRegex(RuntimeError, "Commit verification failed"):
                    reproduce.ensure_repo_pinned(clone_dir, repo_url, expected_sha)

    def test_fails_when_existing_dir_is_not_a_git_worktree(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            url, c1, _c2, _c3 = self._create_upstream_repo(root)
            non_git_dir = root / "plain-dir"
            non_git_dir.mkdir()
            with self.assertRaises(subprocess.CalledProcessError):
                reproduce.ensure_repo_pinned(non_git_dir, url, c1, name="bad/dir")

            # A subdirectory inside an existing git checkout must also fail closed.
            outer_clone = root / "outer"
            reproduce.ensure_repo_pinned(outer_clone, url, c1, name="outer/repo")
            nested = outer_clone / "nested"
            nested.mkdir()
            with self.assertRaisesRegex(RuntimeError, "not a standalone git worktree"):
                reproduce.ensure_repo_pinned(nested, url, c1, name="nested/dir")

    def test_fails_on_mismatched_origin_url(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            url, c1, _c2, _c3 = self._create_upstream_repo(root)
            clone_dir = root / "cached"
            reproduce.ensure_repo_pinned(clone_dir, url, c1, name="test/repo")

            tampered_url = (root / "other-upstream").as_uri()
            with self.assertRaisesRegex(RuntimeError, "Remote origin URL mismatch"):
                reproduce.ensure_repo_pinned(clone_dir, tampered_url, c1, name="test/repo")

    def test_fails_on_dirty_preexisting_worktree(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            url, c1, c2, _c3 = self._create_upstream_repo(root)

            # 1) Untracked file persists across non-conflicting checkout.
            untracked_dir = root / "dirty-untracked"
            reproduce.ensure_repo_pinned(untracked_dir, url, c1, name="test/repo")
            (untracked_dir / "extra.txt").write_text("tampered\n", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "Dirty worktree detected"):
                reproduce.ensure_repo_pinned(untracked_dir, url, c2, name="test/repo")

            # 2) Modified tracked file.
            modified_dir = root / "dirty-modified"
            reproduce.ensure_repo_pinned(modified_dir, url, c1, name="test/repo")
            (modified_dir / "README.md").write_text("tampered\n", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "Dirty worktree detected"):
                reproduce.ensure_repo_pinned(modified_dir, url, c1, name="test/repo")

            # 3) Staged change.
            staged_dir = root / "dirty-staged"
            reproduce.ensure_repo_pinned(staged_dir, url, c1, name="test/repo")
            (staged_dir / "staged.txt").write_text("staged\n", encoding="utf-8")
            _git(staged_dir, "add", "staged.txt")
            with self.assertRaisesRegex(RuntimeError, "Dirty worktree detected"):
                reproduce.ensure_repo_pinned(staged_dir, url, c2, name="test/repo")

    def test_fails_on_dirty_post_checkout_worktree(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            clone_dir = root / "existing"
            clone_dir.mkdir()
            expected_sha = "a" * 40
            repo_url = "https://example.invalid/repo.git"
            status_calls = 0

            def fake_run(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
                nonlocal status_calls
                if "--show-toplevel" in cmd:
                    return subprocess.CompletedProcess(cmd, 0, stdout=f"{clone_dir}\n", stderr="")
                if "remote" in cmd and "get-url" in cmd:
                    return subprocess.CompletedProcess(cmd, 0, stdout=f"{repo_url}\n", stderr="")
                if "status" in cmd and "--porcelain" in cmd:
                    status_calls += 1
                    stdout = "" if status_calls == 1 else "?? injected.txt\n"
                    return subprocess.CompletedProcess(cmd, 0, stdout=stdout, stderr="")
                if "cat-file" in cmd:
                    return subprocess.CompletedProcess(cmd, 0)
                if "checkout" in cmd:
                    return subprocess.CompletedProcess(cmd, 0)
                if "rev-parse" in cmd and "HEAD" in cmd:
                    return subprocess.CompletedProcess(cmd, 0, stdout=f"{expected_sha}\n", stderr="")
                raise AssertionError(f"Unexpected command: {cmd}")

            with mock.patch.object(reproduce.subprocess, "run", side_effect=fake_run):
                with self.assertRaisesRegex(RuntimeError, "post-checkout"):
                    reproduce.ensure_repo_pinned(clone_dir, repo_url, expected_sha)


if __name__ == "__main__":
    unittest.main()
