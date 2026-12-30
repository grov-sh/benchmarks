#!/usr/bin/env python3
"""Reproduce grov CI native verification benchmarks on flagship open-source repos."""
import argparse
import json
import re
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

SHA_RE = re.compile(r"^[0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})?$")

REPOS = [
    ("microsoft/vscode", "https://github.com/microsoft/vscode.git", "0126b8a38ef4d968e293a402ce45af5a6d03efe5", "src"),
    ("honojs/hono", "https://github.com/honojs/hono.git", "602ee7762c7fe2e1152a64ab963fdd38f190c0a7", "src"),
    ("axios/axios", "https://github.com/axios/axios.git", "c044b62edc4eca49a19928a12cd480d706054e9f", "lib"),
    ("BurntSushi/ripgrep", "https://github.com/BurntSushi/ripgrep.git", "496a9db8afade4e21334133af92fabff15f7cf4e", "crates"),
    ("tokio-rs/tokio", "https://github.com/tokio-rs/tokio.git", "dd77de25ced8055364479293555b3f9d306463b9", "tokio/src"),
    ("evanw/esbuild", "https://github.com/evanw/esbuild.git", "f6058f8364fe7ab91ca57a83e02577ed74c9cae4", "internal"),
    ("django/django", "https://github.com/django/django.git", "bb4be85f88aa6535bcebf2cf2f7ea5661d8b45b5", "django"),
    ("fastapi/fastapi", "https://github.com/fastapi/fastapi.git", "7cc661ea2f63568045e62e654fb1f5dc7beabc71", "fastapi"),
    ("apple/swift-argument-parser", "https://github.com/apple/swift-argument-parser.git", "56a2bc5f22e05cce8d3dfddda6112bd7aca01141", "Sources"),
    ("facebook/zstd", "https://github.com/facebook/zstd.git", "9943ea1f2693dc150750b9b90ab728544431091d", "lib"),
    ("nlohmann/json", "https://github.com/nlohmann/json.git", "f19ae72ba9be6d51f0c360915228bfd52077f114", "include"),
    ("rails/rails", "https://github.com/rails/rails.git", "47939803a3fb48a5d606cbdb9e9a9c280902820c", "activerecord/lib"),
]


def validate_sha(sha: str, repo_name: str = "") -> str:
    if not isinstance(sha, str) or not SHA_RE.fullmatch(sha):
        label = f" for {repo_name}" if repo_name else ""
        raise ValueError(f"Invalid or missing commit SHA{label}: {sha!r}")
    return sha.lower()


def _has_commit(repo_dir: Path, expected_sha: str) -> bool:
    res = subprocess.run(
        ["git", "-C", str(repo_dir), "cat-file", "-e", f"{expected_sha}^{{commit}}"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return res.returncode == 0


def _ensure_clean_worktree(repo_dir: Path, stage: str) -> None:
    status_res = subprocess.run(
        ["git", "-C", str(repo_dir), "status", "--porcelain", "--untracked-files=all"],
        check=True,
        capture_output=True,
        text=True,
    )
    if status_res.stdout.strip():
        raise RuntimeError(
            f"Dirty worktree detected in {repo_dir} ({stage}); refusing to benchmark tampered checkout"
        )


def _verify_existing_repo(repo_dir: Path, url: str) -> None:
    top_res = subprocess.run(
        ["git", "-C", str(repo_dir), "rev-parse", "--show-toplevel"],
        check=True,
        capture_output=True,
        text=True,
    )
    toplevel = top_res.stdout.strip()
    if not toplevel or Path(toplevel).resolve() != repo_dir.resolve():
        raise RuntimeError(
            f"Existing directory is not a standalone git worktree: {repo_dir}"
        )

    origin_res = subprocess.run(
        ["git", "-C", str(repo_dir), "remote", "get-url", "origin"],
        check=True,
        capture_output=True,
        text=True,
    )
    actual_url = origin_res.stdout.strip()
    if actual_url != url:
        raise RuntimeError(
            f"Remote origin URL mismatch for {repo_dir}: expected {url!r}, got {actual_url!r}"
        )

    _ensure_clean_worktree(repo_dir, "pre-checkout")


def ensure_repo_pinned(repo_dir: Path, url: str, sha: str, name: str = "") -> str:
    expected_sha = validate_sha(sha, name or url)
    if not repo_dir.exists():
        subprocess.run(
            ["git", "clone", "--depth", "1", "--no-checkout", "--", url, str(repo_dir)],
            check=True,
        )
    else:
        _verify_existing_repo(repo_dir, url)

    if not _has_commit(repo_dir, expected_sha):
        fetch = subprocess.run(
            ["git", "-C", str(repo_dir), "fetch", "--depth", "1", "origin", expected_sha],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if fetch.returncode != 0:
            shallow_res = subprocess.run(
                ["git", "-C", str(repo_dir), "rev-parse", "--is-shallow-repository"],
                check=True,
                capture_output=True,
                text=True,
            )
            if shallow_res.stdout.strip() == "true":
                subprocess.run(
                    ["git", "-C", str(repo_dir), "fetch", "--unshallow", "origin"],
                    check=True,
                )
            else:
                subprocess.run(
                    ["git", "-C", str(repo_dir), "fetch", "origin"],
                    check=True,
                )
            if not _has_commit(repo_dir, expected_sha):
                subprocess.run(
                    [
                        "git",
                        "-C",
                        str(repo_dir),
                        "fetch",
                        "origin",
                        "+refs/heads/*:refs/remotes/origin/*",
                    ],
                    check=True,
                )

    subprocess.run(
        ["git", "-C", str(repo_dir), "checkout", "--detach", expected_sha],
        check=True,
    )
    head_res = subprocess.run(
        ["git", "-C", str(repo_dir), "rev-parse", "--verify", "HEAD"],
        check=True,
        capture_output=True,
        text=True,
    )
    actual_sha = head_res.stdout.strip().lower()
    if actual_sha != expected_sha:
        raise RuntimeError(
            f"Commit verification failed for {repo_dir}: expected {expected_sha}, got {actual_sha}"
        )
    _ensure_clean_worktree(repo_dir, "post-checkout")
    return actual_sha


def timed(cmd: list[str], cwd: Path) -> float:
    t0 = time.perf_counter()
    subprocess.run(cmd, cwd=cwd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return (time.perf_counter() - t0) * 1000.0


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repos-dir", required=True)
    ap.add_argument("--binary", default="grov")
    ap.add_argument("--runs", type=int, default=3)
    args = ap.parse_args()
    root = Path(args.repos_dir)
    root.mkdir(parents=True, exist_ok=True)
    out = []
    for name, url, sha, target in REPOS:
        repo_dir = root / name.split("/")[-1]
        pinned_sha = ensure_repo_pinned(repo_dir, url, sha, name=name)
        target_dir = repo_dir / target
        cold_runs = []
        for _ in range(args.runs):
            with tempfile.TemporaryDirectory() as cache_dir:
                cold_runs.append(timed([args.binary, "ci", "check", "--path", str(target_dir), "--fast", "--cache-dir", cache_dir], repo_dir))
        with tempfile.TemporaryDirectory() as cache_dir:
            timed([args.binary, "ci", "check", "--path", str(target_dir), "--fast", "--cache-dir", cache_dir], repo_dir)
            warm_runs = [timed([args.binary, "ci", "check", "--path", str(target_dir), "--fast", "--cache-dir", cache_dir], repo_dir) for _ in range(args.runs)]
        row = {"repo": name, "commitSha": pinned_sha, "coldMedianMs": round(statistics.median(cold_runs), 1), "warmMedianMs": round(statistics.median(warm_runs), 1)}
        print(json.dumps(row))
        out.append(row)


if __name__ == "__main__":
    main()
