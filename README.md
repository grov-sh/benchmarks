# grov Benchmarks — Open Cryptographic Witness

Independent, reproducible, and cryptographically verifiable benchmarks for **[grov](https://grov.sh/benchmarks)** with **zero runtime dependencies** (pure Node.js >= 22 built-ins so anyone can audit 100% of the code in two minutes).

## How grov Proves Benchmark Authenticity (Zero Trust in grov's Servers)

Self-published vendor benchmarks normally require trusting the vendor's word. This repository eliminates that trust assumption using three independent public cryptographic anchors:

1. **Independent Public Witness (GitHub Actions):**
   [`.github/workflows/witness-benchmarks.yml`](.github/workflows/witness-benchmarks.yml) runs this open-source harness directly on GitHub-hosted runners against the live public `grov` API — the exact same API every customer uses.
2. **Freshness Proof (NIST Randomness Beacon v2):**
   At the start of every witness run, [`src/freshness.mjs`](src/freshness.mjs) fetches the latest live pulse from the **[NIST Randomness Beacon v2](https://beacon.nist.gov/beacon/2.0/pulse/last)** (`beacon.nist.gov`) and embeds its `pulseIndex`, `timeStamp`, and 512-bit `outputValue` into `results/latest.json`. Because future NIST beacon outputs cannot be predicted, results cannot be pre-computed or cherry-picked ahead of time.
3. **Keyless Cryptographic Attestation (Sigstore + Fulcio + Rekor + GitHub SLSA):**
   When GitHub Actions completes a witness run, GitHub's OIDC issuer (`https://token.actions.githubusercontent.com`) mints a short-lived Fulcio X.509 certificate tied to this exact repository and workflow, signs `results/latest.json` via **`cosign`**, records the signature in the public append-only **Rekor** Merkle transparency log (`results/latest.sigstore.json`), and publishes a **GitHub SLSA Build Provenance** attestation (`actions/attest-build-provenance`).

> **Attestation Honesty:** `results/latest.json` is seeded with our verified high-level 8-vCPU results (`attestation_status: "awaiting_first_witness_run"`). No `results/latest.sigstore.json` bundle is ever fabricated; it is produced exclusively by real GitHub Actions OIDC witness runs.

## Current Verified High-Level Results (8-vCPU)

| Suite | grov Result | Reference |
| --- | --- | --- |
| **Compute & CI (`ci-router` 5-Axis)** | `grov (ARM64)` **98.9 (Grade A)** · `grov (x86_64)` **96.7 (Grade A)** | `#1 of 7` (`+9.0` / `+6.8` pts vs 89.9 leader) |
| **Render & Cost (20-Provider Quadrant, 341f @ 720p)** | `grov Dedicated` **24.3 min / 26.7¢** · `grov Shared` **27.9 min / 12.6¢** | `#1` and `#2` fastest (median 43.9 min / 41¢) |
| **Sandbox Fork & Startup Latency** | `grov (x86_64)` **0.03 ms p50** (24.6 ms / 1k) · `grov (ARM64)` **0.05 ms p50** (44.6 ms / 1k) | `255x` / `153x` faster than 7.66 ms leader |
| **Git Throughput (`entireio/forgemark`)** | `grov (x86_64)` **80,624 pushes/s** (2.15M clones/s) · `grov (ARM64)` **33,287 pushes/s** (188k clones/s) | `0.00%` error rate (`192x` / `79x` vs 418 baseline) |
| **Apple Platform Builds & Simulator** | `grov (x86_64)` **81,141 modules/s**, **0.34 ms** `@2x` (2,934 FPS) · `grov (ARM64)` **45,258 modules/s**, **0.39 ms** (2,547 FPS) | Standard public 8-vCPU sandboxes |

Full machine-readable JSON: [`results/latest.json`](results/latest.json) · Live web view: <https://grov.sh/benchmarks>

## Repository Layout (Zero Runtime Dependencies)

- [`src/canonical.mjs`](src/canonical.mjs) — Deterministic key-sorted canonical JSON serializer and SHA-256 digest helpers (`node:crypto`).
- [`src/freshness.mjs`](src/freshness.mjs) — Live NIST Randomness Beacon v2 pulse fetcher and validator.
- [`src/leak-guard.mjs`](src/leak-guard.mjs) — Hashed zero-leak guard enforcing that public outputs contain only high-level product metrics.
- [`src/verify.mjs`](src/verify.mjs) — Zero-dependency verifier using `node:crypto` + ASN.1/DER X.509 extension parsing to verify `results/latest.json`, Fulcio OIDC SAN identity, Fulcio OIDC issuer extensions (`1.3.6.1.4.1.57264.1.1` / `.1.8`), ECDSA/Ed25519 signatures, and Rekor transparency log metadata.
- [`src/run-benchmarks.mjs`](src/run-benchmarks.mjs) — Auditable public benchmark witness runner (`GROV_API_KEY` live mode + `--check-existing` mode).
- [`test/verify.test.mjs`](test/verify.test.mjs) — Pure `node:test` verification suite covering canonical hashing, NIST beacon parsing, leak guard, and end-to-end cryptographic Sigstore bundle verification (valid, tampered payload, wrong identity, wrong issuer).

## Reproduce It Yourself

Requires **Node.js >= 22** (no `npm install` needed — zero third-party dependencies).

```bash
# 1. Run unit tests, repo-wide leak check, and local payload verification
npm test
npm run check-leaks
npm run verify

# 2. Reproduce live benchmarks directly against the public grov API
GROV_API_KEY="your_grov_api_key" npm run bench

# 3. Validate an existing snapshot without an API key
node src/run-benchmarks.mjs --check-existing
```

## Verify a Witnessed Run Locally

Once a GitHub Actions witness run publishes `results/latest.sigstore.json`, verify it independently with either the built-in zero-dependency verifier, official Sigstore `cosign`, or the GitHub CLI:

```bash
# Built-in zero-dependency Node.js verifier
node src/verify.mjs \
  --results results/latest.json \
  --bundle results/latest.sigstore.json

# Official Sigstore cosign verification (Fulcio + Rekor transparency log)
cosign verify-blob \
  --bundle results/latest.sigstore.json \
  --certificate-identity-regexp "^https://github\.com/grov-sh/benchmarks/" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
  results/latest.json

# GitHub SLSA Build Provenance verification
gh attestation verify results/latest.json \
  --repo grov-sh/benchmarks
```

## License

[MIT](LICENSE)
