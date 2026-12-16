import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  canonicalJson,
  computeBenchmarksDigest,
  sha256Digest,
  sha256Hex,
} from "./canonical.mjs";
import { parseNistBeaconPulse } from "./freshness.mjs";
import { assertNoInternalLeaks } from "./leak-guard.mjs";

export const DEFAULT_IDENTITY_REGEXP = /^https:\/\/github\.com\/grov-sh\/benchmarks\//;
export const DEFAULT_OIDC_ISSUER = "https://token.actions.githubusercontent.com";

export const FULCIO_OIDS = Object.freeze({
  OIDC_ISSUER_V1: "1.3.6.1.4.1.57264.1.1",
  OIDC_ISSUER_V2: "1.3.6.1.4.1.57264.1.8",
  BUILD_SIGNER_URI: "1.3.6.1.4.1.57264.1.9",
  SOURCE_REPO_URI: "1.3.6.1.4.1.57264.1.12",
  BUILD_SIGNER_DIGEST: "1.3.6.1.4.1.57264.1.18",
  SUBJECT_ALT_NAME: "2.5.29.17",
});

/**
 * Reads a single ASN.1 DER Tag-Length-Value element starting at `offset`.
 *
 * @param {Buffer} buf
 * @param {number} offset
 */
export function readDerTlv(buf, offset) {
  if (offset < 0 || offset >= buf.length) {
    throw new Error(`DER parse error: offset ${offset} out of bounds (${buf.length})`);
  }
  const tag = buf[offset];
  let cursor = offset + 1;
  if (cursor >= buf.length) {
    throw new Error("DER parse error: truncated length");
  }
  const lenByte = buf[cursor];
  cursor += 1;

  let length;
  if ((lenByte & 0x80) === 0) {
    length = lenByte;
  } else {
    const numOctets = lenByte & 0x7f;
    if (numOctets === 0 || numOctets > 4) {
      throw new Error(`DER parse error: unsupported length octets (${numOctets})`);
    }
    if (cursor + numOctets > buf.length) {
      throw new Error("DER parse error: truncated multi-byte length");
    }
    length = 0;
    for (let i = 0; i < numOctets; i += 1) {
      length = (length << 8) | buf[cursor + i];
    }
    cursor += numOctets;
  }

  const endOffset = cursor + length;
  if (endOffset > buf.length) {
    throw new Error(`DER parse error: value overflows buffer (${endOffset} > ${buf.length})`);
  }

  return {
    tag,
    headerLength: cursor - offset,
    contentOffset: cursor,
    length,
    endOffset,
    content: buf.subarray(cursor, endOffset),
  };
}

/**
 * Decodes DER OBJECT IDENTIFIER content bytes into dotted decimal string.
 *
 * @param {Buffer} content
 * @returns {string}
 */
export function decodeDerOid(content) {
  if (!content || content.length === 0) {
    throw new Error("DER OID error: empty OID bytes");
  }
  const first = content[0];
  const arcs = [Math.floor(first / 40), first % 40];
  let value = 0;
  let inMultiByte = false;
  for (let i = 1; i < content.length; i += 1) {
    const byte = content[i];
    value = (value << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) {
      arcs.push(value);
      value = 0;
      inMultiByte = false;
    } else {
      inMultiByte = true;
    }
  }
  if (inMultiByte) {
    throw new Error("DER OID error: unterminated base-128 arc");
  }
  return arcs.join(".");
}

/**
 * Extracts all X.509 v3 extensions from a DER-encoded certificate as a Map
 * of OID -> raw `extnValue` OCTET STRING bytes.
 *
 * @param {Buffer} certDer
 * @returns {Map<string, Buffer>}
 */
export function extractX509Extensions(certDer) {
  const extensions = new Map();
  const certSeq = readDerTlv(certDer, 0);
  if (certSeq.tag !== 0x30) {
    throw new Error(`Expected X.509 Certificate SEQUENCE (0x30), got 0x${certSeq.tag.toString(16)}`);
  }

  const tbsSeq = readDerTlv(certDer, certSeq.contentOffset);
  if (tbsSeq.tag !== 0x30) {
    throw new Error(`Expected TBSCertificate SEQUENCE (0x30), got 0x${tbsSeq.tag.toString(16)}`);
  }

  let cursor = tbsSeq.contentOffset;
  let extWrapper = null;
  while (cursor < tbsSeq.endOffset) {
    const field = readDerTlv(certDer, cursor);
    if (field.tag === 0xa3) {
      extWrapper = field;
      break;
    }
    cursor = field.endOffset;
  }

  if (!extWrapper) {
    return extensions;
  }

  const extSeq = readDerTlv(certDer, extWrapper.contentOffset);
  if (extSeq.tag !== 0x30) {
    throw new Error(`Expected Extensions SEQUENCE (0x30), got 0x${extSeq.tag.toString(16)}`);
  }

  let extCursor = extSeq.contentOffset;
  while (extCursor < extSeq.endOffset) {
    const ext = readDerTlv(certDer, extCursor);
    if (ext.tag === 0x30) {
      let inner = ext.contentOffset;
      const oidTlv = readDerTlv(certDer, inner);
      if (oidTlv.tag === 0x06) {
        const oid = decodeDerOid(oidTlv.content);
        inner = oidTlv.endOffset;
        let nextTlv = readDerTlv(certDer, inner);
        // Optional critical BOOLEAN (0x01)
        if (nextTlv.tag === 0x01) {
          inner = nextTlv.endOffset;
          nextTlv = readDerTlv(certDer, inner);
        }
        if (nextTlv.tag === 0x04) {
          extensions.set(oid, nextTlv.content);
        }
      }
    }
    extCursor = ext.endOffset;
  }

  return extensions;
}

/**
 * Decodes a Fulcio string extension value (handles both DER-wrapped UTF8String/IA5String
 * used by Fulcio v2 extensions like `.1.8` and raw UTF-8 bytes used by Fulcio v1 `.1.1`).
 *
 * @param {Buffer | undefined} rawValue
 * @returns {string | null}
 */
export function decodeFulcioExtensionString(rawValue) {
  if (!rawValue || rawValue.length === 0) return null;
  const firstTag = rawValue[0];
  if (firstTag === 0x0c || firstTag === 0x16 || firstTag === 0x13) {
    try {
      const inner = readDerTlv(rawValue, 0);
      if (inner.endOffset === rawValue.length) {
        return inner.content.toString("utf8").trim();
      }
    } catch {
      // Fall through to raw UTF-8 decode
    }
  }
  return rawValue.toString("utf8").trim();
}

/**
 * Extracts URI Subject Alternative Names from an X.509 certificate using both
 * Node's X509Certificate.subjectAltName and DER extension 2.5.29.17 parsing.
 *
 * @param {crypto.X509Certificate} cert
 * @param {Map<string, Buffer>} extensions
 * @returns {Array<string>}
 */
export function extractCertificateSanUris(cert, extensions) {
  const uris = new Set();

  if (typeof cert.subjectAltName === "string" && cert.subjectAltName.length > 0) {
    for (const part of cert.subjectAltName.split(", ")) {
      if (part.startsWith("URI:")) {
        uris.add(part.slice(4).trim());
      }
    }
  }

  const sanBytes = extensions.get(FULCIO_OIDS.SUBJECT_ALT_NAME);
  if (sanBytes && sanBytes.length > 0) {
    try {
      const seq = readDerTlv(sanBytes, 0);
      if (seq.tag === 0x30) {
        let cursor = seq.contentOffset;
        while (cursor < seq.endOffset) {
          const item = readDerTlv(sanBytes, cursor);
          // [6] IMPLICIT IA5String uniformResourceIdentifier
          if (item.tag === 0x86) {
            uris.add(item.content.toString("utf8").trim());
          }
          cursor = item.endOffset;
        }
      }
    } catch {
      // Rely on Node X509Certificate.subjectAltName entries
    }
  }

  return Array.from(uris);
}

function mapHashAlgorithm(sigstoreAlg) {
  switch (sigstoreAlg) {
    case "SHA2_384":
      return "sha384";
    case "SHA2_512":
      return "sha512";
    case "SHA2_256":
    default:
      return "sha256";
  }
}

/**
 * Verifies a Sigstore bundle (v0.1 / v0.2 / v0.3) over the exact raw bytes
 * of an artifact using pure Node `node:crypto` + ASN.1/DER X.509 inspection.
 *
 * @param {Buffer} rawArtifactBytes
 * @param {Record<string, any>} bundle
 * @param {{
 *   expectedIdentityRegex?: RegExp,
 *   expectedOidcIssuer?: string
 * }} [options]
 */
export function verifySigstoreBundle(rawArtifactBytes, bundle, options = {}) {
  if (!bundle || typeof bundle !== "object") {
    throw new Error("Invalid Sigstore bundle: expected JSON object");
  }

  const expectedIdentityRegex = options.expectedIdentityRegex ?? DEFAULT_IDENTITY_REGEXP;
  const expectedOidcIssuer = options.expectedOidcIssuer ?? DEFAULT_OIDC_ISSUER;

  const mediaType = typeof bundle.mediaType === "string" ? bundle.mediaType : "";
  if (mediaType && !mediaType.startsWith("application/vnd.dev.sigstore.bundle")) {
    throw new Error(`Unsupported Sigstore bundle mediaType: ${mediaType}`);
  }

  const messageSignature = bundle.messageSignature;
  if (!messageSignature || typeof messageSignature.signature !== "string") {
    throw new Error("Invalid Sigstore bundle: missing messageSignature.signature");
  }

  const signatureBytes = Buffer.from(messageSignature.signature, "base64");
  if (signatureBytes.length === 0) {
    throw new Error("Invalid Sigstore bundle: empty signature bytes");
  }

  const digestAlgName = mapHashAlgorithm(messageSignature.messageDigest?.algorithm);

  // If bundle includes messageDigest, verify it matches rawArtifactBytes
  if (messageSignature.messageDigest?.digest) {
    const expectedDigestBytes = Buffer.from(messageSignature.messageDigest.digest, "base64");
    const actualDigestBytes = crypto
      .createHash(digestAlgName)
      .update(rawArtifactBytes)
      .digest();
    if (
      expectedDigestBytes.length !== actualDigestBytes.length ||
      !crypto.timingSafeEqual(expectedDigestBytes, actualDigestBytes)
    ) {
      throw new Error("Sigstore bundle messageDigest does not match artifact bytes");
    }
  }

  const vm = bundle.verificationMaterial;
  if (!vm || typeof vm !== "object") {
    throw new Error("Invalid Sigstore bundle: missing verificationMaterial");
  }

  const certBase64 =
    vm.certificate?.rawBytes ??
    vm.x509CertificateChain?.certificates?.[0]?.rawBytes ??
    null;

  if (typeof certBase64 !== "string" || certBase64.length === 0) {
    throw new Error(
      "Invalid Sigstore bundle: missing X.509 certificate in verificationMaterial",
    );
  }

  const certDer = Buffer.from(certBase64, "base64");
  const cert = new crypto.X509Certificate(certDer);
  const extensions = extractX509Extensions(certDer);

  // 1. Verify cryptographic signature directly over raw artifact bytes
  const keyType = cert.publicKey.asymmetricKeyType;
  let signatureValid = false;
  if (keyType === "ed25519") {
    signatureValid = crypto.verify(null, rawArtifactBytes, cert.publicKey, signatureBytes);
  } else {
    signatureValid = crypto.verify(
      digestAlgName,
      rawArtifactBytes,
      cert.publicKey,
      signatureBytes,
    );
  }

  if (!signatureValid) {
    throw new Error(
      `Cryptographic signature verification FAILED for ${keyType || "unknown"} certificate key`,
    );
  }

  // 2. Verify Fulcio OIDC Certificate Identity SAN
  const sanUris = extractCertificateSanUris(cert, extensions);
  const buildSignerUri = decodeFulcioExtensionString(
    extensions.get(FULCIO_OIDS.BUILD_SIGNER_URI),
  );
  const candidateIdentities = [...sanUris];
  if (buildSignerUri && !candidateIdentities.includes(buildSignerUri)) {
    candidateIdentities.push(buildSignerUri);
  }

  const matchedIdentity = candidateIdentities.find((uri) =>
    expectedIdentityRegex.test(uri),
  );
  if (!matchedIdentity) {
    throw new Error(
      `Certificate identity mismatch: expected ${expectedIdentityRegex}, got [${candidateIdentities.join(", ") || "none"}]`,
    );
  }

  // 3. Verify Fulcio OIDC Issuer extension (v2 .1.8 or v1 .1.1)
  const oidcIssuerV2 = decodeFulcioExtensionString(
    extensions.get(FULCIO_OIDS.OIDC_ISSUER_V2),
  );
  const oidcIssuerV1 = decodeFulcioExtensionString(
    extensions.get(FULCIO_OIDS.OIDC_ISSUER_V1),
  );
  const oidcIssuer = oidcIssuerV2 || oidcIssuerV1;

  if (oidcIssuer !== expectedOidcIssuer) {
    throw new Error(
      `Fulcio OIDC issuer mismatch: expected "${expectedOidcIssuer}", got "${oidcIssuer || "none"}"`,
    );
  }

  // 4. Extract Rekor transparency log metadata and verify certificate validity window
  const tlogEntries = Array.isArray(vm.tlogEntries) ? vm.tlogEntries : [];
  const primaryEntry = tlogEntries[0] ?? null;

  const integratedTimeSeconds =
    primaryEntry?.integratedTime !== undefined && primaryEntry?.integratedTime !== null
      ? Number(primaryEntry.integratedTime)
      : null;

  const integratedTimeIso =
    integratedTimeSeconds !== null && Number.isFinite(integratedTimeSeconds)
      ? new Date(integratedTimeSeconds * 1000).toISOString()
      : null;

  const validFromMs = Date.parse(cert.validFrom);
  const validToMs = Date.parse(cert.validTo);

  if (integratedTimeSeconds !== null && Number.isFinite(integratedTimeSeconds)) {
    const integratedMs = integratedTimeSeconds * 1000;
    if (integratedMs < validFromMs || integratedMs > validToMs) {
      throw new Error(
        `Rekor integratedTime (${integratedTimeIso}) falls outside certificate validity window (${cert.validFrom} .. ${cert.validTo})`,
      );
    }
  }

  const rekor = primaryEntry
    ? {
        logIndex:
          primaryEntry.logIndex !== undefined ? Number(primaryEntry.logIndex) : null,
        logId: primaryEntry.logId?.keyId ?? null,
        integratedTime: integratedTimeSeconds,
        integratedTimeIso,
        hasInclusionPromise: Boolean(primaryEntry.inclusionPromise?.signedEntryTimestamp),
        hasInclusionProof: Boolean(
          primaryEntry.inclusionProof?.hashes?.length ||
            primaryEntry.inclusionProof?.checkpoint,
        ),
      }
    : null;

  return {
    verified: true,
    mediaType: mediaType || "unknown",
    keyType,
    digestAlgorithm: digestAlgName,
    certificate: {
      subject: cert.subject,
      issuer: cert.issuer,
      validFrom: cert.validFrom,
      validTo: cert.validTo,
      fingerprint256: cert.fingerprint256,
      sanUris,
      matchedIdentity,
      oidcIssuer,
      sourceRepositoryUri: decodeFulcioExtensionString(
        extensions.get(FULCIO_OIDS.SOURCE_REPO_URI),
      ),
      buildSignerDigest: decodeFulcioExtensionString(
        extensions.get(FULCIO_OIDS.BUILD_SIGNER_DIGEST),
      ),
    },
    rekor,
  };
}

/**
 * Validates the schema, deterministic digest, freshness metadata (if present),
 * zero-leak hygiene, and optional Sigstore bundle for a `results/latest.json` file.
 *
 * @param {{
 *   resultsPath: string,
 *   bundlePath?: string,
 *   expectedIdentityRegex?: RegExp,
 *   expectedOidcIssuer?: string
 * }} params
 */
export function verifyResultsFile(params) {
  const resultsPath = path.resolve(params.resultsPath);
  const rawBytes = fs.readFileSync(resultsPath);
  const rawText = rawBytes.toString("utf8");

  assertNoInternalLeaks(rawText, path.basename(resultsPath));

  const doc = JSON.parse(rawText);
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error("Invalid results JSON: top-level value must be an object");
  }

  if (doc.schemaVersion !== "2.0.0") {
    throw new Error(`Unsupported schemaVersion: ${String(doc.schemaVersion)}`);
  }
  if (doc.product !== "grov") {
    throw new Error(`Unexpected product field: ${String(doc.product)}`);
  }
  if (doc.status !== "verified") {
    throw new Error(`Unexpected benchmark status: ${String(doc.status)}`);
  }
  if (typeof doc.measured_at !== "string" || Number.isNaN(Date.parse(doc.measured_at))) {
    throw new Error(`Invalid measured_at timestamp: ${String(doc.measured_at)}`);
  }
  if (!Array.isArray(doc.suites) || doc.suites.length === 0) {
    throw new Error("Invalid results JSON: suites array must be non-empty");
  }
  if (!doc.renderQuadrant || !Array.isArray(doc.renderQuadrant.grovMarkers)) {
    throw new Error("Invalid results JSON: missing renderQuadrant dataset");
  }

  const expectedDocDigest = computeBenchmarksDigest(doc);
  if (doc.sha256 !== expectedDocDigest) {
    throw new Error(
      `Benchmark document sha256 mismatch: file has ${doc.sha256}, computed ${expectedDocDigest}`,
    );
  }

  let freshness = null;
  if (doc.witness?.freshness) {
    freshness = parseNistBeaconPulse(doc.witness.freshness);
  }

  assertNoInternalLeaks(doc, `${path.basename(resultsPath)} (parsed)`);

  const fileSha256 = sha256Digest(rawBytes);
  const canonicalSha256 = sha256Digest(canonicalJson(doc));

  let sigstore = null;
  if (params.bundlePath) {
    const resolvedBundlePath = path.resolve(params.bundlePath);
    const bundleText = fs.readFileSync(resolvedBundlePath, "utf8");
    const bundleJson = JSON.parse(bundleText);
    sigstore = verifySigstoreBundle(rawBytes, bundleJson, {
      expectedIdentityRegex: params.expectedIdentityRegex,
      expectedOidcIssuer: params.expectedOidcIssuer,
    });
  }

  return {
    ok: true,
    resultsPath,
    fileSha256,
    fileSha256Hex: sha256Hex(rawBytes),
    canonicalSha256,
    documentSha256: doc.sha256,
    measuredAt: doc.measured_at,
    status: doc.status,
    attestationStatus: doc.attestation_status ?? "unspecified",
    suiteCount: doc.suites.length,
    freshness,
    leakCheck: "passed",
    sigstore,
  };
}

function parseCliArgs(argv) {
  const opts = {
    resultsPath: "results/latest.json",
    bundlePath: undefined,
    identityRegexp: undefined,
    oidcIssuer: undefined,
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--results" && argv[i + 1]) {
      opts.resultsPath = argv[++i];
    } else if (arg === "--bundle" && argv[i + 1]) {
      opts.bundlePath = argv[++i];
    } else if (arg === "--identity-regexp" && argv[i + 1]) {
      opts.identityRegexp = new RegExp(argv[++i]);
    } else if (arg === "--oidc-issuer" && argv[i + 1]) {
      opts.oidcIssuer = argv[++i];
    } else if (arg === "--json") {
      opts.json = true;
    }
  }
  return opts;
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCli) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const report = verifyResultsFile({
      resultsPath: opts.resultsPath,
      bundlePath: opts.bundlePath,
      expectedIdentityRegex: opts.identityRegexp,
      expectedOidcIssuer: opts.oidcIssuer,
    });

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log("[verify] OK: benchmark payload verified");
      console.log(`  Results file:      ${opts.resultsPath}`);
      console.log(`  Measured at:       ${report.measuredAt}`);
      console.log(`  Attestation state: ${report.attestationStatus}`);
      console.log(`  Document SHA-256:  ${report.documentSha256}`);
      console.log(`  Canonical SHA-256: ${report.canonicalSha256}`);
      console.log(`  File SHA-256:      ${report.fileSha256}`);
      console.log(`  Leak guard:        ${report.leakCheck}`);
      if (report.freshness) {
        console.log(
          `  NIST Beacon pulse: #${report.freshness.pulseIndex} (${report.freshness.timeStamp})`,
        );
      }
      if (report.sigstore) {
        console.log("  Sigstore bundle:   VERIFIED");
        console.log(`    Identity SAN:    ${report.sigstore.certificate.matchedIdentity}`);
        console.log(`    OIDC Issuer:     ${report.sigstore.certificate.oidcIssuer}`);
        console.log(`    Key type:        ${report.sigstore.keyType}`);
        if (report.sigstore.rekor) {
          console.log(
            `    Rekor logIndex:  ${report.sigstore.rekor.logIndex} (${report.sigstore.rekor.integratedTimeIso || "n/a"})`,
          );
        }
      }
    }
  } catch (err) {
    console.error(`[verify] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
