# grov Benchmarks: Reproducible Suites & Open Cryptographic Witness

Independent, reproducible, and cryptographically verifiable benchmarks for **[grov](https://grov.sh/benchmarks)** with **zero runtime dependencies** (pure Node.js >= 22 and Python 3 standard library so anyone can audit and rerun 100% of the code in minutes).

## Canonical Public Mirrors & Live Feeds

- **grov Hosted Mirror:** <https://grov.sh/grov/benchmarks> (`git clone https://grov.sh/grov/benchmarks.git`)
- **GitHub Public Witness Repo:** <https://github.com/grov-sh/benchmarks> (`git clone https://github.com/grov-sh/benchmarks.git`)
- **Interactive Web Dashboard:** <https://grov.sh/benchmarks>
- **Signed JSON Feed:** <https://grov.sh/benchmarks/latest.json>
- **Live API Feed:** <https://api.grov.sh/v1/benchmarks/latest> (backwards-compatible alias: <https://api.grov.sh/grov/v1/benchmarks/latest>)
- **Sigstore OIDC Witness Bundle:** <https://grov.sh/benchmarks/latest.sigstore.json>

## How grov Proves Benchmark Authenticity (Zero Trust in grov's Servers)

Self-published vendor benchmarks normally require trusting the vendor's word. This repository eliminates that trust assumption using three independent public cryptographic anchors:

1. **Independent Public Witness (GitHub Actions):**
   [`.github/workflows/witness-benchmarks.yml`](.github/workflows/witness-benchmarks.yml) runs on public GitHub-hosted `ubuntu-latest` runners against live public `grov.sh` and `api.grov.sh` endpoints.
2. **Freshness Proof (NIST Randomness Beacon v2):**
   At the start of every witness run, [`src/freshness.mjs`](src/freshness.mjs) fetches the live pulse from the **[NIST Randomness Beacon v2](https://beacon.nist.gov/beacon/2.0/pulse/last)** (`beacon.nist.gov`) and embeds its `pulseIndex`, `timeStamp`, and 512-bit `outputValue` into `results/latest.json`. Because future NIST beacon outputs cannot be predicted, witness payloads cannot be pre-computed ahead of time.
3. **Keyless Cryptographic Attestation (Sigstore + Fulcio + Rekor + GitHub SLSA):**
   When GitHub Actions completes a witness run, GitHub's OIDC issuer (`https://token.actions.githubusercontent.com`) mints a short-lived Fulcio X.509 certificate tied to this exact repository and workflow, signs `results/latest.json` via **`cosign`**, records the signature in the public append-only **Rekor** transparency log (`results/latest.sigstore.json`), and publishes a **GitHub SLSA Build Provenance** attestation (`actions/attest-build-provenance`).

## Published Verified Results Summary

Full methodology, sample sizes, hardware classes, percentile formulas (`p50`/`p95`/`p99`), and competitor baseline citations live in [`results/METHODOLOGY.md`](results/METHODOLOGY.md) and [`results/latest.json`](results/latest.json).

| Suite | grov Result | Hardware / Scope | Date | Harness |
| --- | --- | --- | --- | --- |
| **grov CI Native Verification (12 Flagship OSS Repos)** | **4.98 s cold** (`10.2x`) / **710.7 ms warm** (`71.4x`) vs `50.78 s` standard tools (`14,651` files, `5.58M` LOC) | `macOS ARM64` 14-core, 48 GB RAM, `grov 1.0.9`, 3 runs median | `2026-12-25` | [`suites/grov-ci-verify/reproduce.py`](suites/grov-ci-verify/reproduce.py) |
| **Compute & CI (`ci-router.com` 5-Axis, 8-vCPU)** | **98.9 (#1 Overall, Grade A)** (`+9.0` pts vs `89.9` Boat CI) | Production 8-vCPU `grov` compute | `2026-12-16` | `ci-router.com` 5-axis |
| **Render & Cost (20-Provider Quadrant, 341f @ 720p)** | `grov Dedicated` **24.3 min / 26.7c** (`#1` fastest) / `grov Shared` **27.9 min / 12.6c** (`#2` fastest) | Production 8-vCPU vs 20-provider median `43.9 min / 41c` | `2026-12-16` | 8-vCPU render suite |
| **Sandbox Fork & Lifecycle (`grov box`)** | **0.03 ms p50** warm fork (`24.6 ms` / 1,000 parallel); live HTTPS `0.574 ms` pause / `0.585 ms` thaw / `9.0 ms` exec | Production `api.grov.sh` (`nano` 1 vCPU / 1 GiB) | `2026-12-16` & `2026-12-25` | [`harnesses/sandbox-lifecycle.mjs`](harnesses/sandbox-lifecycle.mjs) |
| **Repository Throughput (`entireio/forgemark`)** | **80,624 pushes/s**, **1.43 ms p99**, **0.00%** errors, **2.15M clones/s** | Production hosted repositories (64 writers, 60s) | `2026-12-16` | [`harnesses/forgemark-runner.sh`](harnesses/forgemark-runner.sh) |
| **macOS ARM64 CI Builds** | **45,258 modules/s**, **0.03 ms** `grov box` fork, **56 s** signed & notarized `grov.app` release | Production `macOS ARM64` CI (excludes iOS Simulator UI) | `2026-12-16` & `2026-12-25` | [`harnesses/ci-startup-probe.mjs`](harnesses/ci-startup-probe.mjs) |
| **Incremental Test Selection (12 Repos / 600 Real PRs)** | **99.3% median skip**, **0** missed code regressions (`3` live V8 + `9` graph replay) | `50` consecutive PRs/repo (`50`-repo / `2,500`-PR corpus) | `2026-12-25` | [`results/suites/shipbench.json`](results/suites/shipbench.json) |
| **Next Frontier CPU Burst & GPU Primitives** | **4.01x** 3s 1W->4W CPU burst (`3.980x` staging live), **269 us** Scram UDS edit-to-test, **614 ms** CUDA checkpoint | 96-vCPU ARM64, 288-vCPU x86_64, NVIDIA L4, `macOS ARM64` | `2026-12-25` & `2026-12-27` | [`suites/next-frontier/cpu_burst_probe.py`](suites/next-frontier/cpu_burst_probe.py) |

> **Scope Note:** iOS Simulator UI testing is explicitly excluded from public benchmark claims.

## Repository Layout

- [`harnesses/`](harnesses/): Self-contained, zero-dependency runnable harnesses:
  - [`harnesses/api-public-probe.mjs`](harnesses/api-public-probe.mjs): Live black-box HTTP status and p50/p95/p99 RTT probe (no API key needed).
  - [`harnesses/git-http-probe.mjs`](harnesses/git-http-probe.mjs): Live black-box Git smart-HTTP `ls-remote` and shallow clone p50/p95/p99 probe (no API key needed).
  - [`harnesses/sandbox-lifecycle.mjs`](harnesses/sandbox-lifecycle.mjs): Live `grov box` create/exec/delete latency harness against `https://api.grov.sh/v1/boxes` (`GROV_API_KEY`).
  - [`harnesses/forgemark-runner.sh`](harnesses/forgemark-runner.sh): Reproducible `entireio/forgemark` build and execution wrapper.
  - [`harnesses/render-quadrant-341f.sh`](harnesses/render-quadrant-341f.sh): Reproducible 8-vCPU 341-frame 720p render benchmark harness (Blender scene or procedural FFmpeg 720p).
  - [`harnesses/ci-startup-probe.mjs`](harnesses/ci-startup-probe.mjs): Local cold/warm `grov ci check` p50/p95/p99 timing harness.
  - [`harnesses/stats.mjs`](harnesses/stats.mjs): Linear-interpolated p50/p95/p99 statistics helper.
- [`suites/`](suites/): Pinned benchmark suites and raw per-suite reference data:
  - [`suites/grov-ci-verify/`](suites/grov-ci-verify/): 12 flagship OSS repo verification reproducer (`reproduce.py`, `oss-results.json`, `test_reproduce.py`).
  - [`suites/next-frontier/`](suites/next-frontier/): Synchronized 1W vs 4W CPU burst and sustained quota clamp probe (`cpu_burst_probe.py`, `results.json`, `test_next_frontier.py`).
- [`results/`](results/):
  - [`results/latest.json`](results/latest.json): Canonical benchmark dataset with deterministic SHA-256 and NIST freshness metadata.
  - [`results/latest.sigstore.json`](results/latest.sigstore.json): Keyless GitHub Actions OIDC -> Fulcio -> Rekor Sigstore bundle (generated exclusively by GitHub Actions).
  - [`results/manifest.json`](results/manifest.json): File, canonical, and document SHA-256 manifest.
  - [`results/METHODOLOGY.md`](results/METHODOLOGY.md): Full methodology, sample sizes, hardware specs, and baseline citations.
  - [`results/suites/`](results/suites/): Per-suite raw sanitized JSON summaries.
- [`src/`](src/): Zero-dependency canonicalizer (`canonical.mjs`), NIST beacon fetcher (`freshness.mjs`), hashed leak guard (`leak-guard.mjs`), witness runner (`run-benchmarks.mjs`), and pure-Node Sigstore/Fulcio/Rekor verifier (`verify.mjs`).

## Reproduce It Yourself

Requires **Node.js >= 22** (no `npm install` needed) and **Python 3.10+** for Python suites.

```bash
# 1. Clone from either canonical mirror
git clone https://github.com/grov-sh/benchmarks.git
# or: git clone https://grov.sh/grov/benchmarks.git
cd benchmarks

# 2. Run all unit tests, Python suite tests, leak guard, and payload verification
npm test
npm run check-leaks
npm run verify
python3 -m unittest discover -s suites/grov-ci-verify -p "test_*.py"
python3 -m unittest discover -s suites/next-frontier -p "test_*.py"

# 3. Run live unauthenticated black-box probes right now (no API key required)
npm run probe:api
npm run probe:git

# 4. Run live grov box lifecycle probe with your own API key
GROV_API_KEY="grov_sk_..." npm run probe:sandbox

# 5. Reproduce the 12 flagship OSS CI benchmarks locally
curl -fsSL https://get.grov.sh | sh
python3 suites/grov-ci-verify/reproduce.py --repos-dir /tmp/oss-repos --runs 3

# 6. Run the synchronized 3s CPU burst & 15s sustained quota probe inside a grov box
python3 suites/next-frontier/cpu_burst_probe.py --duration 3 --sustained-windows 5 --json
```

## Independently Verify the Sigstore OIDC Witness Proof

Verify `results/latest.json` (or the live feed downloaded from `https://grov.sh/benchmarks/latest.json`) against `results/latest.sigstore.json` using any of the three independent methods below:

```bash
# 1. Built-in zero-dependency Node.js verifier (verifies SHA-256, ECDSA, Fulcio OIDC SAN/Issuer, Rekor log, NIST beacon)
node src/verify.mjs \
  --results results/latest.json \
  --bundle results/latest.sigstore.json

# 2. Official Sigstore cosign verification (Fulcio + Rekor transparency log; add --new-bundle-format on cosign v2.x)
cosign verify-blob \
  --new-bundle-format \
  --bundle results/latest.sigstore.json \
  --certificate-identity-regexp "^https://github\.com/grov-sh/benchmarks/\.github/workflows/witness-benchmarks\.yml@refs/heads/main$" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
  results/latest.json

# 3. Verify live grov.sh feed matches byte-for-byte with sha256sum
curl -fsSL https://grov.sh/benchmarks/latest.json -o /tmp/live-latest.json
curl -fsSL https://grov.sh/benchmarks/latest.sigstore.json -o /tmp/live-latest.sigstore.json
sha256sum results/latest.json /tmp/live-latest.json

# 4. GitHub SLSA Build Provenance verification
gh attestation verify results/latest.json \
  --repo grov-sh/benchmarks
```

## License

[MIT](LICENSE)
