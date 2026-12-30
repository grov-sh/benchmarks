# Benchmark Methodology & Provenance

This document describes the exact measurement methodology, sample sizes, percentile calculations, hardware classes, and verification provenance for every dataset published in `results/latest.json` and mirrored across `https://grov.sh/grov/benchmarks`, `https://github.com/grov-sh/benchmarks`, `https://grov.sh/benchmarks`, and `https://api.grov.sh/v1/benchmarks/latest`.

## 1. Statistical Method (p50 / p95 / p99)

All latency harnesses in `harnesses/` compute percentiles using linear interpolation on sorted millisecond samples (`harnesses/stats.mjs`):

- `rank = (p / 100) * (n - 1)`
- `value = sorted[floor(rank)] * (1 - weight) + sorted[ceil(rank)] * weight`
- Reported summary fields: `count`, `minMs`, `p50Ms`, `p95Ms`, `p99Ms`, `maxMs`, `meanMs`.

Single-number headlines for multi-run suites (`suites/grov-ci-verify`, `liveSandboxLifecycle`) report the **median (p50)** across timed runs so transient network or scheduler outliers do not distort central tendency.

## 2. Live Witnessed Probes (Executed on Every GitHub Actions Witness Run)

Every scheduled and manual run of `.github/workflows/witness-benchmarks.yml` executes directly on public GitHub-hosted `ubuntu-latest` runners with zero trust in grov's servers:

1. **Freshness Proof:** Fetches the live **NIST Randomness Beacon v2** pulse from `https://beacon.nist.gov/beacon/2.0/pulse/last` and embeds `pulseIndex`, `timeStamp`, `uri`, and 512-bit `outputValue` into `results/latest.json`.
2. **Public API & Feed Probe (`harnesses/api-public-probe.mjs`):** Measures live HTTP status and end-to-end RTT (`p50`, `p95`, `p99`, `n=5` runs per target) against:
   - `https://grov.sh/benchmarks/latest.json`
   - `https://grov.sh/grov/benchmarks`
   - `https://api.grov.sh/openapi/boxes.json`
   - `https://api.grov.sh/v1/benchmarks/latest` (and backwards-compatible alias `https://api.grov.sh/grov/v1/benchmarks/latest`)
3. **Public Git Smart-HTTP Probe (`harnesses/git-http-probe.mjs`):** Measures real unauthenticated `git ls-remote --heads` (`n=5`) and shallow `git clone --depth 1` (`n=3`) latency (`p50`, `p95`, `p99`) against public `grov.sh` Git hosting.
4. **Optional Live Sandbox Lifecycle Probe (`harnesses/sandbox-lifecycle.mjs`):** When `GROV_API_KEY` is provided, creates a `nano` `grov box` via `POST https://api.grov.sh/v1/boxes`, times `n=10` `/exec` calls (`true`), and destroys the sandbox via `DELETE`.
5. **Keyless Cryptographic Signing:** Signs the exact raw bytes of `results/latest.json` via GitHub Actions OIDC -> Sigstore Fulcio -> Rekor (`results/latest.sigstore.json`) and emits a GitHub SLSA Build Provenance attestation.

## 3. Suite-by-Suite Hardware, Sample Size, Date & Baseline Sources

| Suite ID | Measurement Date | Hardware / Scope | Sample Size | Reproducible Harness | Competitor Baseline Source |
| --- | --- | --- | --- | --- | --- |
| `live-public-probes` | Every witness run | GitHub-hosted `ubuntu-latest` -> live `grov.sh` & `api.grov.sh` | `5` HTTP + `5` `ls-remote` + `3` shallow clone | `harnesses/api-public-probe.mjs`, `harnesses/git-http-probe.mjs` | Direct live observation |
| `grov-ci-verify` | `2026-12-25` | `macOS ARM64` (14-core ARM64, 48 GB RAM), `grov 1.0.9` | `3` timed runs/mode across `12` pinned OSS repos (`14,651` files, `5.58M` LOC) + `5` runs on `10`-language polyglot suite (`720` files) | `suites/grov-ci-verify/reproduce.py` | Local standard toolchains (`tsc 6.0.3`, `swift 6.4`, `go 1.27.4`, `rustc 1.100.1`, `clang 21.0.0`, `python 3.15.2`, `ruby 4.0.9`, `oxlint 1.94.0`, `sqlite3 3.54.0`) at identical pinned SHAs |
| `liveSandboxLifecycle` | `2026-12-25` | Production `api.grov.sh`, `nano` (`1 vCPU`, `1 GiB` RAM) | `10` exec runs, `5` pause runs, `3` lifecycle runs | `harnesses/sandbox-lifecycle.mjs` | Live HTTPS + host measurements |
| `next-frontier` | `2026-12-25` & `2026-12-27` | 96-vCPU ARM64 host, 288-vCPU x86_64 host, NVIDIA L4 (Driver `580.196.07` / CUDA `13.0`), `macOS ARM64` 14-core | Synchronized 3s burst + 15s (5x3s) sustained clamp + micro-op loops | `suites/next-frontier/cpu_burst_probe.py` | Direct hardware & staging HTTPS measurement |
| `compute-ci-8vcpu` | `2026-12-16` | Production 8-vCPU `grov` compute | Standard 5-axis composite (`CPU`, `MEM`, `FS`, `IO`, `NET`) | `ci-router.com` 5-axis suite | Published `ci-router.com` 8-vCPU provider leaderboard |
| `sandbox-render-quadrant` | `2026-12-16` | Production 8-vCPU `grov Dedicated` and `grov Shared` | 341 frames rendered at 720p | 8-vCPU render workload | 20-provider published 8-vCPU render time & list price dataset (median `43.9 min`, `41c`) |
| `sandbox-fork-latency` | `2026-12-16` | Production `grov box` compute | Warm fork median (`p50`) + `1,000`-sandbox parallel launch batch | `harnesses/sandbox-lifecycle.mjs` | Published cloud sandbox single-launch p50 dataset |
| `forgemark` | `2026-12-16` | Production hosted `grov` repositories | 64 concurrent writers, 60s saturation | `harnesses/forgemark-runner.sh` (`entireio/forgemark`) | Published `entireio/forgemark` baseline (`418 pushes/s`) and provider figures |
| `apple-builds-simulator` (macOS ARM64 CI) | `2026-12-16` | Production `macOS ARM64` CI | Parallel module compilation (`45,258 modules/s`) & 56s signed/notarized release dogfood | `grov ci check` / macOS ARM64 CI | Published macOS runner pricing & startup reference |
| `shipbench` | `2026-12-25` | `12` OSS repos / `600` consecutive real PRs (`3` live V8 execution + `9` dependency graph replay) | `50` consecutive PRs per repo | Internal 50-repo / 2,500-PR CI verification harness | Full-suite reference execution + historical 50-repo baseline |
| `dogfood` | `2026-12-25` | `grov` CI building `grov` itself | `3` full rebuilds (`977.0 s` median) vs `8` incremental PR runs (`152.2 s` median, `48.1 s` fastest) | `grov` CI history | Before vs. after on identical repository |

## 4. Explicit Scope Exclusions

- **iOS Simulator UI testing is explicitly excluded from public benchmark claims.** All macOS ARM64 CI claims cover Swift/Darwin module builds, code signing (`codesign --verify --strict`), notarization (`notarytool`), App Store Connect uploads, and per-millisecond billing.
- **Unverified loadtest rows (`grov-loadtest`)** are omitted from serialized `latest.json` until verified end-to-end.
- **Zero internal infrastructure leaks:** Every file in this repository and every published JSON snapshot is scanned by `src/leak-guard.mjs` before commit and before signing.
