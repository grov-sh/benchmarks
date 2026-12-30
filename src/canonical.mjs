import crypto from "node:crypto";

/**
 * Recursively sorts object keys in deterministic lexicographic order while
 * preserving array order and omitting `undefined` object entries.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
export function canonicalize(value) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : canonicalize(item)));
  }
  const sorted = {};
  const keys = Object.keys(value).sort();
  for (const key of keys) {
    const entry = value[key];
    if (entry !== undefined) {
      sorted[key] = canonicalize(entry);
    }
  }
  return sorted;
}

/**
 * Deterministic newline-free UTF-8 canonical JSON representation.
 *
 * @param {unknown} obj
 * @returns {string}
 */
export function canonicalJson(obj) {
  return JSON.stringify(canonicalize(obj));
}

/**
 * Computes lowercase hexadecimal SHA-256 of UTF-8 string or raw byte buffer.
 *
 * @param {string | Buffer | Uint8Array} input
 * @returns {string}
 */
export function sha256Hex(input) {
  const bytes =
    typeof input === "string"
      ? Buffer.from(input, "utf8")
      : Buffer.isBuffer(input)
        ? input
        : Buffer.from(input);
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/**
 * Computes `sha256:<hex>` digest string of UTF-8 string or raw byte buffer.
 *
 * @param {string | Buffer | Uint8Array} input
 * @returns {string}
 */
export function sha256Digest(input) {
  return `sha256:${sha256Hex(input)}`;
}

/**
 * Computes the deterministic benchmark document digest matching
 * `https://grov.sh/benchmarks/latest.json` so citations and witness outputs
 * share an identical cross-checked `sha256` identifier.
 *
 * @param {Record<string, any>} doc
 * @returns {string}
 */
export function computeBenchmarksDigest(doc) {
  const core = {
    schemaVersion: doc.schemaVersion,
    product: doc.product,
    status: doc.status,
    cadence: doc.cadence,
    measured_at: doc.measured_at,
    suites: doc.suites.map((suite) => ({
      id: suite.id,
      status: suite.status,
      grovResults: suite.grovResults.map((res) => ({
        id: res.id,
        label: res.label,
        value: res.value,
        formattedValue: res.formattedValue,
      })),
    })),
    renderQuadrant: {
      suiteId: doc.renderQuadrant.suiteId,
      medianRenderMinutes: doc.renderQuadrant.medianRenderMinutes,
      medianCostCents: doc.renderQuadrant.medianCostCents,
      grovMarkers: doc.renderQuadrant.grovMarkers.map((marker) => ({
        id: marker.id,
        label: marker.label,
        renderMinutes: marker.renderMinutes,
        costCents: marker.costCents,
      })),
    },
  };

  if (doc.shipbench && doc.shipbench.sampleStats) {
    core.shipbench = {
      suiteId: doc.shipbench.suiteId,
      reposTotal: doc.shipbench.sampleStats.reposTotal,
      realPrsEvaluated: doc.shipbench.sampleStats.realPrsEvaluated,
      grovV2MedianSkipPct: doc.shipbench.sampleStats.grovV2MedianSkipPct,
    };
  }
  if (doc.loadtest && doc.loadtest.metrics) {
    core.loadtest = {
      suiteId: doc.loadtest.suiteId,
      status: doc.loadtest.status,
      gate0Rps: doc.loadtest.metrics.gate0Rps,
      apiUsP99Ms: doc.loadtest.metrics.apiUsP99Ms,
    };
  }

  return sha256Digest(JSON.stringify(core));
}
