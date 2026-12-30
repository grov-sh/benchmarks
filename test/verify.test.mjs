import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  canonicalJson,
  computeBenchmarksDigest,
  sha256Digest,
  sha256Hex,
} from "../src/canonical.mjs";
import { fetchFreshnessPulse, parseNistBeaconPulse } from "../src/freshness.mjs";
import {
  FORBIDDEN_PUBLIC_TERMS,
  assertNoInternalLeaks,
  findInternalLeaks,
  hashLeakTerm,
  scanDirectoryForLeaks,
} from "../src/leak-guard.mjs";
import { buildManifest, buildWitnessDocument } from "../src/run-benchmarks.mjs";
import {
  DEFAULT_OIDC_ISSUER,
  FULCIO_OIDS,
  verifyResultsFile,
  verifySigstoreBundle,
} from "../src/verify.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const LATEST_RESULTS_PATH = path.join(REPO_ROOT, "results", "latest.json");

// ---------------------------------------------------------------------------
// Minimal pure-Node ASN.1 DER builder strictly for ephemeral test certificates
// ---------------------------------------------------------------------------

function derLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  if (len < 0x100) return Buffer.from([0x81, len]);
  if (len < 0x10000) return Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
  throw new Error(`Unsupported DER length in test helper: ${len}`);
}

function derTlv(tag, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return Buffer.concat([Buffer.from([tag]), derLength(buf.length), buf]);
}

function derSequence(items) {
  return derTlv(0x30, Buffer.concat(items));
}

function derSet(items) {
  return derTlv(0x31, Buffer.concat(items));
}

function derInteger(bytes) {
  let buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buf[0] & 0x80) {
    buf = Buffer.concat([Buffer.from([0x00]), buf]);
  }
  return derTlv(0x02, buf);
}

function derBitString(bytes) {
  return derTlv(0x03, Buffer.concat([Buffer.from([0x00]), bytes]));
}

function derOctetString(bytes) {
  return derTlv(0x04, bytes);
}

function derUtf8String(text) {
  return derTlv(0x0c, Buffer.from(text, "utf8"));
}

function derOid(dotted) {
  const parts = dotted.split(".").map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i];
    const encoded = [val & 0x7f];
    val >>>= 7;
    while (val > 0) {
      encoded.unshift((val & 0x7f) | 0x80);
      val >>>= 7;
    }
    out.push(...encoded);
  }
  return derTlv(0x06, Buffer.from(out));
}

function derUtcTime(date) {
  const pad = (n) => String(n).padStart(2, "0");
  const yy = String(date.getUTCFullYear()).slice(-2);
  const str =
    yy +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    "Z";
  return derTlv(0x17, Buffer.from(str, "ascii"));
}

function derCommonName(cn) {
  return derSequence([derSet([derSequence([derOid("2.5.4.3"), derUtf8String(cn)])])]);
}

function buildExtension(oid, valueBytes) {
  return derSequence([derOid(oid), derOctetString(valueBytes)]);
}

/**
 * Generates an ephemeral self-signed ECDSA P-256 X.509 v3 test certificate
 * carrying Fulcio-compatible SAN URI and OIDC Issuer extensions.
 */
function createEphemeralTestCert({
  sanUri,
  oidcIssuer = DEFAULT_OIDC_ISSUER,
  oidcIssuerVersion = "v2",
  notBefore = new Date(Date.now() - 60_000),
  notAfter = new Date(Date.now() + 600_000),
}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const sigAlg = derSequence([derOid("1.2.840.10045.4.3.2")]); // ecdsa-with-SHA256

  const extList = [];
  if (sanUri) {
    const sanSeq = derSequence([derTlv(0x86, Buffer.from(sanUri, "utf8"))]);
    extList.push(buildExtension(FULCIO_OIDS.SUBJECT_ALT_NAME, sanSeq));
    extList.push(buildExtension(FULCIO_OIDS.BUILD_SIGNER_URI, derUtf8String(sanUri)));
  }
  if (oidcIssuer) {
    if (oidcIssuerVersion === "v1") {
      extList.push(
        buildExtension(FULCIO_OIDS.OIDC_ISSUER_V1, Buffer.from(oidcIssuer, "utf8")),
      );
    } else {
      extList.push(
        buildExtension(FULCIO_OIDS.OIDC_ISSUER_V2, derUtf8String(oidcIssuer)),
      );
    }
  }

  const tbsCert = derSequence([
    derTlv(0xa0, derInteger([0x02])), // v3
    derInteger(crypto.randomBytes(16)),
    sigAlg,
    derCommonName("ephemeral-test-fulcio-ca"),
    derSequence([derUtcTime(notBefore), derUtcTime(notAfter)]),
    derCommonName("ephemeral-test-signer"),
    spkiDer,
    derTlv(0xa3, derSequence(extList)),
  ]);

  const certSig = crypto.sign("sha256", tbsCert, privateKey);
  const certDer = derSequence([tbsCert, sigAlg, derBitString(certSig)]);

  return { certDer, privateKey, publicKey };
}

function createEphemeralSigstoreBundle(payloadBytes, certOpts, bundleVersion = "0.3") {
  const { certDer, privateKey } = createEphemeralTestCert(certOpts);
  const signature = crypto.sign("sha256", payloadBytes, privateKey);
  const digest = crypto.createHash("sha256").update(payloadBytes).digest();
  const integratedTime = Math.floor(Date.now() / 1000);

  const verificationMaterial =
    bundleVersion === "0.1"
      ? {
          x509CertificateChain: {
            certificates: [{ rawBytes: certDer.toString("base64") }],
          },
          tlogEntries: [
            {
              logIndex: "424242",
              logId: { keyId: Buffer.from("test-rekor-log-id").toString("base64") },
              integratedTime: String(integratedTime),
              inclusionPromise: {
                signedEntryTimestamp: Buffer.from("test-set").toString("base64"),
              },
            },
          ],
        }
      : {
          certificate: { rawBytes: certDer.toString("base64") },
          tlogEntries: [
            {
              logIndex: "987654321",
              logId: { keyId: Buffer.from("test-rekor-log-id").toString("base64") },
              integratedTime: String(integratedTime),
              inclusionProof: {
                logIndex: "987654321",
                rootHash: crypto.randomBytes(32).toString("base64"),
                treeSize: "999999999",
                hashes: [crypto.randomBytes(32).toString("base64")],
                checkpoint: "rekor.sigstore.dev - test checkpoint",
              },
            },
          ],
        };

  return {
    mediaType:
      bundleVersion === "0.1"
        ? "application/vnd.dev.sigstore.bundle+json;version=0.1"
        : "application/vnd.dev.sigstore.bundle.v0.3+json",
    verificationMaterial,
    messageSignature: {
      messageDigest: {
        algorithm: "SHA2_256",
        digest: digest.toString("base64"),
      },
      signature: signature.toString("base64"),
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Canonical JSON & SHA-256 tests
// ---------------------------------------------------------------------------

test("canonicalJson sorts keys recursively and emits newline-free UTF-8", () => {
  const a = { z: 1, a: { d: 4, b: [3, { y: 2, x: 1 }] }, undef: undefined };
  const b = { a: { b: [3, { x: 1, y: 2 }], d: 4 }, z: 1 };

  const canonA = canonicalJson(a);
  const canonB = canonicalJson(b);

  assert.equal(canonA, canonB);
  assert.equal(canonA, '{"a":{"b":[3,{"x":1,"y":2}],"d":4},"z":1}');
  assert.equal(canonA.includes("\n"), false);
});

test("sha256Hex matches FIPS 180-4 test vector and computeBenchmarksDigest matches results/latest.json", () => {
  assert.equal(
    sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(
    sha256Digest("abc"),
    "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );

  const doc = JSON.parse(fs.readFileSync(LATEST_RESULTS_PATH, "utf8"));
  assert.equal(computeBenchmarksDigest(doc), doc.sha256);
  assert.match(doc.sha256, /^sha256:[0-9a-f]{64}$/);
});

// ---------------------------------------------------------------------------
// 2. NIST Randomness Beacon v2 freshness tests
// ---------------------------------------------------------------------------

test("parseNistBeaconPulse and fetchFreshnessPulse validate NIST beacon v2 responses", async () => {
  const sampleOutput = "a".repeat(128);
  const mockPayload = {
    pulse: {
      uri: "https://beacon.nist.gov/beacon/2.0/chain/2/pulse/1234567",
      timeStamp: "2026-12-16T03:00:00.000Z",
      outputValue: sampleOutput.toUpperCase(),
      pulseIndex: 1234567,
      chainIndex: 2,
      certificateId: "0123456789abcdef",
    },
  };

  const parsed = parseNistBeaconPulse(mockPayload);
  assert.equal(parsed.source, "nist-randomness-beacon-v2");
  assert.equal(parsed.pulseIndex, 1234567);
  assert.equal(parsed.outputValue, sampleOutput);

  const fetched = await fetchFreshnessPulse({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => mockPayload,
    }),
  });
  assert.deepEqual(fetched, parsed);

  await assert.rejects(
    () =>
      fetchFreshnessPulse({
        fetchImpl: async () => ({ ok: false, status: 503, statusText: "Unavailable" }),
      }),
    /HTTP 503/,
  );

  assert.throws(() => parseNistBeaconPulse({ pulse: { uri: "https://evil.example" } }), /uri/);
  assert.throws(
    () =>
      parseNistBeaconPulse({
        pulse: {
          uri: "https://beacon.nist.gov/beacon/2.0/chain/2/pulse/1",
          timeStamp: "2026-12-16T03:00:00Z",
          outputValue: "short",
          pulseIndex: 1,
        },
      }),
    /outputValue/,
  );
});

// ---------------------------------------------------------------------------
// 3. Zero-leak guard tests & full repo-wide scan
// ---------------------------------------------------------------------------

test("leak-guard loads 58 hashed rules, catches token/compound/bigram/JSON patterns, and passes repo-wide scan", () => {
  assert.equal(FORBIDDEN_PUBLIC_TERMS.length, 58);
  const seenDigests = new Set();
  for (const rule of FORBIDDEN_PUBLIC_TERMS) {
    assert.match(rule.digest, /^[0-9a-f]{64}$/);
    assert.equal(seenDigests.has(rule.digest), false, `Duplicate digest for ${rule.id}`);
    seenDigests.add(rule.digest);
  }

  // Test matching semantics (case-insensitive, underscore, hyphen-prefix, comma, bigram, JSON)
  const syntheticRules = [
    "secretword",
    "two word",
    "x9-",
    "sys_flag",
    "region-alpha",
    "99,000",
    "my-compound",
  ];

  assert.ok(findInternalLeaks("contains SECRETWORD here", { extraRules: syntheticRules }).length > 0);
  assert.ok(findInternalLeaks("contains Two   Word phrase", { extraRules: syntheticRules }).length > 0);
  assert.ok(findInternalLeaks("instance x9-standard-8", { extraRules: syntheticRules }).length > 0);
  assert.ok(findInternalLeaks("flag SYS_FLAG enabled", { extraRules: syntheticRules }).length > 0);
  assert.ok(findInternalLeaks("deployed in region-alpha4-b", { extraRules: syntheticRules }).length > 0);
  assert.ok(findInternalLeaks("fleet size 99,000 nodes", { extraRules: syntheticRules }).length > 0);
  assert.ok(findInternalLeaks("using my-compound tech", { extraRules: syntheticRules }).length > 0);
  assert.throws(
    () =>
      assertNoInternalLeaks(
        { nested: { deep: ["ok", "SECRETWORD"] } },
        "synthetic-json",
        { extraRules: syntheticRules },
      ),
    /Internal leak guard triggered in synthetic-json/,
  );

  // Clean public strings must not trigger false positives
  assert.equal(
    findInternalLeaks("grov (ARM64) 98.9 Grade A, grov (x86_64) 96.7 Grade A").length,
    0,
  );
  assert.equal(hashLeakTerm("ABC"), hashLeakTerm("abc"));

  // Entire repository scan (zero file exemptions!)
  const repoScan = scanDirectoryForLeaks(REPO_ROOT);
  assert.ok(repoScan.filesScanned >= 8, `Expected >= 8 files scanned, got ${repoScan.filesScanned}`);
  assert.deepEqual(repoScan.leaks, []);
});

// ---------------------------------------------------------------------------
// 4. Cryptographic Sigstore bundle & X.509 Fulcio verification tests
// ---------------------------------------------------------------------------

test("verifyResultsFile validates results/latest.json cleanly", () => {
  const report = verifyResultsFile({ resultsPath: LATEST_RESULTS_PATH });
  assert.equal(report.ok, true);
  assert.equal(report.status, "verified");
  assert.ok(
    report.attestationStatus === "attested" ||
      report.attestationStatus === "awaiting_first_witness_run",
  );
  assert.equal(report.leakCheck, "passed");
  assert.equal(report.suiteCount, 4);
  assert.equal(report.sigstore, null);
});

test("verifySigstoreBundle verifies valid ECDSA P-256 Fulcio v0.3 & v0.1 bundles", () => {
  const payloadBytes = fs.readFileSync(LATEST_RESULTS_PATH);
  const validSan =
    "https://github.com/grov-sh/benchmarks/.github/workflows/witness-benchmarks.yml@refs/heads/main";

  // Sigstore bundle v0.3 with Fulcio OIDC Issuer v2 extension (.1.8)
  const bundleV3 = createEphemeralSigstoreBundle(
    payloadBytes,
    { sanUri: validSan, oidcIssuer: DEFAULT_OIDC_ISSUER, oidcIssuerVersion: "v2" },
    "0.3",
  );
  const resV3 = verifySigstoreBundle(payloadBytes, bundleV3);
  assert.equal(resV3.verified, true);
  assert.equal(resV3.keyType, "ec");
  assert.equal(resV3.certificate.matchedIdentity, validSan);
  assert.equal(resV3.certificate.oidcIssuer, DEFAULT_OIDC_ISSUER);
  assert.equal(resV3.rekor.logIndex, 987654321);
  assert.equal(resV3.rekor.hasInclusionProof, true);

  // Sigstore bundle v0.1 with x509CertificateChain & Fulcio OIDC Issuer v1 extension (.1.1)
  const bundleV1 = createEphemeralSigstoreBundle(
    payloadBytes,
    { sanUri: validSan, oidcIssuer: DEFAULT_OIDC_ISSUER, oidcIssuerVersion: "v1" },
    "0.1",
  );
  const resV1 = verifySigstoreBundle(payloadBytes, bundleV1);
  assert.equal(resV1.verified, true);
  assert.equal(resV1.certificate.oidcIssuer, DEFAULT_OIDC_ISSUER);
  assert.equal(resV1.rekor.logIndex, 424242);
  assert.equal(resV1.rekor.hasInclusionPromise, true);
});

test("verifySigstoreBundle rejects 1-byte tampered payload, wrong OIDC identity, and wrong OIDC issuer", () => {
  const payloadBytes = fs.readFileSync(LATEST_RESULTS_PATH);
  const validSan =
    "https://github.com/grov-sh/benchmarks/.github/workflows/witness-benchmarks.yml@refs/heads/main";

  const validBundle = createEphemeralSigstoreBundle(payloadBytes, {
    sanUri: validSan,
    oidcIssuer: DEFAULT_OIDC_ISSUER,
  });

  // 1-byte tamper on payload (both with and without messageDigest field)
  const tamperedBytes = Buffer.from(payloadBytes);
  tamperedBytes[tamperedBytes.length - 2] ^= 0x01;
  assert.throws(
    () => verifySigstoreBundle(tamperedBytes, validBundle),
    /messageDigest does not match/,
  );

  const bundleWithoutMessageDigest = structuredClone(validBundle);
  delete bundleWithoutMessageDigest.messageSignature.messageDigest;
  assert.throws(
    () => verifySigstoreBundle(tamperedBytes, bundleWithoutMessageDigest),
    /Cryptographic signature verification FAILED/,
  );

  // Wrong OIDC identity SAN (different repository)
  const wrongRepoBundle = createEphemeralSigstoreBundle(payloadBytes, {
    sanUri:
      "https://github.com/untrusted-org/benchmarks/.github/workflows/witness-benchmarks.yml@refs/heads/main",
    oidcIssuer: DEFAULT_OIDC_ISSUER,
  });
  assert.throws(
    () => verifySigstoreBundle(payloadBytes, wrongRepoBundle),
    /Certificate identity mismatch/,
  );

  // Wrong OIDC issuer extension
  const wrongIssuerBundle = createEphemeralSigstoreBundle(payloadBytes, {
    sanUri: validSan,
    oidcIssuer: "https://accounts.untrusted.example",
  });
  assert.throws(
    () => verifySigstoreBundle(payloadBytes, wrongIssuerBundle),
    /Fulcio OIDC issuer mismatch/,
  );
});

test("verifyResultsFile works end-to-end with a temporary results + Sigstore bundle pair", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "grov-bench-verify-"));
  try {
    const payloadBytes = fs.readFileSync(LATEST_RESULTS_PATH);
    const tmpResults = path.join(tmpDir, "latest.json");
    const tmpBundle = path.join(tmpDir, "latest.sigstore.json");
    fs.writeFileSync(tmpResults, payloadBytes);

    const bundle = createEphemeralSigstoreBundle(payloadBytes, {
      sanUri:
        "https://github.com/grov-sh/benchmarks/.github/workflows/witness-benchmarks.yml@refs/heads/main",
      oidcIssuer: DEFAULT_OIDC_ISSUER,
    });
    fs.writeFileSync(tmpBundle, JSON.stringify(bundle, null, 2));

    const report = verifyResultsFile({
      resultsPath: tmpResults,
      bundlePath: tmpBundle,
    });
    assert.equal(report.ok, true);
    assert.equal(report.sigstore.verified, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. Witness runner assembly tests
// ---------------------------------------------------------------------------

test("buildWitnessDocument and buildManifest assemble valid, leak-free witness snapshots", () => {
  const baselineDoc = JSON.parse(fs.readFileSync(LATEST_RESULTS_PATH, "utf8"));
  const freshness = parseNistBeaconPulse({
    pulse: {
      uri: "https://beacon.nist.gov/beacon/2.0/chain/2/pulse/555555",
      timeStamp: "2026-12-16T03:30:00.000Z",
      outputValue: "f".repeat(128),
      pulseIndex: 555555,
    },
  });

  const { doc, serialized } = buildWitnessDocument({
    baselineDoc,
    measurements: {
      suites: {
        "compute-ci-8vcpu": {
          grov: { value: 99.1 },
        },
      },
    },
    freshness,
    measuredAt: "2026-12-30T05:00:00Z",
    workflowContext: {
      repository: "grov-sh/benchmarks",
      runId: "123456789",
      runUrl: "https://github.com/grov-sh/benchmarks/actions/runs/123456789",
      commitSha: "0123456789abcdef0123456789abcdef01234567",
    },
  });

  assert.equal(doc.source, "live");
  assert.equal(doc.attestation_status, "attested");
  assert.equal(doc.verification.status, "attested");
  assert.equal(doc.verification.slsa_provenance, true);
  assert.equal(doc.sha256, computeBenchmarksDigest(doc));
  assert.equal(doc.witness.freshness.pulseIndex, 555555);
  assert.equal(doc.suites[0].grovResults[0].value, 99.1);

  const manifest = buildManifest({ doc, serialized });
  assert.equal(manifest.digests.documentSha256, doc.sha256);
  assert.equal(manifest.digests.fileSha256, sha256Digest(serialized));
});

test("harnesses/stats.mjs computes exact p50/p95/p99 summaries", async () => {
  const { percentile, summarizeSamples } = await import("../harnesses/stats.mjs");
  assert.equal(percentile([10, 20, 30, 40, 50], 50), 30);
  assert.equal(percentile([10, 20, 30, 40, 50], 95), 48);
  const summary = summarizeSamples([12.5, 10.0, 15.0, 20.0, 11.0]);
  assert.equal(summary.count, 5);
  assert.equal(summary.minMs, 10);
  assert.equal(summary.p50Ms, 12.5);
  assert.equal(summary.maxMs, 20);
});

test("harnesses/sandbox-lifecycle.mjs reports requires_api_key cleanly when unauthenticated", async () => {
  const { runSandboxLifecycleHarness } = await import("../harnesses/sandbox-lifecycle.mjs");
  const prev = process.env.GROV_API_KEY;
  delete process.env.GROV_API_KEY;
  try {
    const res = await runSandboxLifecycleHarness({ apiKey: "" });
    assert.equal(res.status, "requires_api_key");
    assert.equal(res.suiteId, "live-sandbox-lifecycle");
  } finally {
    if (prev !== undefined) process.env.GROV_API_KEY = prev;
  }
});
