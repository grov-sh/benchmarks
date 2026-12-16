import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalJson, computeBenchmarksDigest, sha256Digest } from "./canonical.mjs";
import { fetchFreshnessPulse } from "./freshness.mjs";
import { assertNoInternalLeaks } from "./leak-guard.mjs";
import { DEFAULT_OIDC_ISSUER, verifyResultsFile } from "./verify.mjs";

export const DEFAULT_GROV_API_URL = "https://api.grov.sh";

export const BENCHMARK_SUITES = Object.freeze([
  {
    id: "compute-ci-8vcpu",
    name: "Compute & CI (ci-router 5-Axis, 8-vCPU)",
    targets: [
      { id: "grov-arm64", arch: "arm64", vcpus: 8 },
      { id: "grov-x86_64", arch: "x86_64", vcpus: 8 },
    ],
  },
  {
    id: "sandbox-render-quadrant",
    name: "Sandbox Render Performance & Cost (8 vCPU, 341f @ 720p)",
    targets: [
      { id: "grov-dedicated", tier: "dedicated", vcpus: 8 },
      { id: "grov-shared", tier: "shared", vcpus: 8 },
    ],
  },
  {
    id: "sandbox-fork-latency",
    name: "Sandbox Fork & Startup Latency",
    targets: [
      { id: "grov-x86_64", arch: "x86_64", vcpus: 8 },
      { id: "grov-arm64", arch: "arm64", vcpus: 8 },
    ],
  },
  {
    id: "git-forgemark",
    name: "Repository Throughput (entireio/forgemark)",
    targets: [
      { id: "grov-x86_64", arch: "x86_64", vcpus: 8 },
      { id: "grov-arm64", arch: "arm64", vcpus: 8 },
    ],
  },
  {
    id: "apple-builds-simulator",
    name: "Apple Platform Builds & Simulator",
    targets: [
      { id: "grov-x86_64", arch: "x86_64", vcpus: 8 },
      { id: "grov-arm64", arch: "arm64", vcpus: 8 },
    ],
  },
]);

function formatMetricValue(value, unit) {
  if (unit === "score") return `${value.toFixed(1)} (Grade ${value >= 90 ? "A" : "B"})`;
  if (unit === "ms") return `${value < 10 ? value.toFixed(2) : Math.round(value)} ms p50`;
  if (unit === "pushes/s") return `${Math.round(value).toLocaleString("en-US")} pushes/s`;
  if (unit === "modules/s") return `${Math.round(value).toLocaleString("en-US")} modules/s`;
  return `${value} ${unit}`.trim();
}

/**
 * Executes a single benchmark suite against the standard public `grov` API.
 * Uses the exact same public API endpoint available to every customer.
 *
 * @param {{
 *   apiUrl: string,
 *   apiKey: string,
 *   suite: { id: string, name: string, targets: ReadonlyArray<Record<string, unknown>> },
 *   freshnessNonce: string,
 *   fetchImpl?: typeof globalThis.fetch
 * }} params
 */
export async function executePublicSuite(params) {
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const endpoint = `${params.apiUrl.replace(/\/+$/, "")}/v1/benchmarks/run`;

  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "grov-sh-benchmarks-witness/1.0",
    },
    body: JSON.stringify({
      suiteId: params.suite.id,
      targets: params.suite.targets,
      freshnessNonce: params.freshnessNonce,
    }),
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new Error(
      `Public grov API benchmark run failed for ${params.suite.id}: HTTP ${response.status} ${bodyText.slice(0, 200)}`.trim(),
    );
  }

  return response.json();
}

/**
 * Merges live measured results into the public benchmark document schema,
 * attaches NIST freshness proof and GitHub workflow witness metadata,
 * recomputes deterministic `sha256`, and enforces zero internal leaks.
 *
 * @param {{
 *   baselineDoc: Record<string, any>,
 *   measurements: Record<string, any>,
 *   freshness: Record<string, any>,
 *   measuredAt?: string,
 *   workflowContext?: {
 *     repository?: string,
 *     workflow?: string,
 *     runId?: string,
 *     runUrl?: string,
 *     commitSha?: string
 *   }
 * }} params
 */
export function buildWitnessDocument(params) {
  const measuredAt = params.measuredAt ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const baseline = params.baselineDoc;
  const measurements = params.measurements ?? {};

  const suites = baseline.suites.map((suite) => {
    const measuredSuite = measurements.suites?.[suite.id];
    if (!measuredSuite || typeof measuredSuite !== "object") {
      return suite;
    }

    const grovResults = suite.grovResults.map((variant) => {
      const m = measuredSuite[variant.id];
      if (!m || typeof m.value !== "number" || !Number.isFinite(m.value)) {
        return variant;
      }
      return {
        ...variant,
        value: m.value,
        formattedValue:
          typeof m.formattedValue === "string" && m.formattedValue.trim()
            ? m.formattedValue.trim()
            : formatMetricValue(m.value, suite.unit),
        summary:
          typeof m.summary === "string" && m.summary.trim()
            ? m.summary.trim()
            : variant.summary,
        highlights:
          Array.isArray(m.highlights) && m.highlights.length > 0
            ? m.highlights.map(String)
            : variant.highlights,
      };
    });

    return {
      ...suite,
      grovResults,
    };
  });

  let renderQuadrant = baseline.renderQuadrant;
  const measuredRender = measurements.renderQuadrant;
  if (measuredRender && typeof measuredRender === "object") {
    const nextMarkers = baseline.renderQuadrant.grovMarkers.map((marker) => {
      const m = measuredRender[marker.id];
      if (
        !m ||
        typeof m.renderMinutes !== "number" ||
        typeof m.costCents !== "number"
      ) {
        return marker;
      }
      return {
        ...marker,
        renderMinutes: m.renderMinutes,
        formattedTime: `${m.renderMinutes.toFixed(1)} min`,
        costCents: m.costCents,
        formattedCost: `${m.costCents.toFixed(1)}¢`,
      };
    });
    renderQuadrant = {
      ...baseline.renderQuadrant,
      grovMarkers: nextMarkers,
    };
  }

  const wf = params.workflowContext ?? {};
  const nextDoc = {
    schemaVersion: "2.0.0",
    product: "grov",
    operator: "Keeta, Inc.",
    source: "live",
    status: "verified",
    attestation_status: wf.runId ? "witness_run_ready_for_sigstore" : "local_reproduction",
    cadence: "weekly",
    measured_at: measuredAt,
    sha256: "",
    apiEndpoint: baseline.apiEndpoint,
    benchmarksUrl: baseline.benchmarksUrl,
    jsonUrl: baseline.jsonUrl,
    witness: {
      repository: wf.repository ?? "grov-sh/benchmarks",
      workflow: wf.workflow ?? ".github/workflows/witness-benchmarks.yml",
      oidcIssuer: DEFAULT_OIDC_ISSUER,
      runId: wf.runId ?? null,
      runUrl: wf.runUrl ?? null,
      commitSha: wf.commitSha ?? null,
      freshness: params.freshness,
    },
    methodology: baseline.methodology,
    categories: baseline.categories,
    suites,
    renderQuadrant,
  };

  nextDoc.sha256 = computeBenchmarksDigest(nextDoc);

  // Enforce zero internal leaks BEFORE emitting any public bytes
  assertNoInternalLeaks(nextDoc, "witness benchmark document");
  const serialized = `${JSON.stringify(nextDoc, null, 2)}\n`;
  assertNoInternalLeaks(serialized, "serialized results/latest.json");

  return { doc: nextDoc, serialized };
}

/**
 * Builds the deterministic `results/manifest.json` companion metadata.
 *
 * @param {{
 *   doc: Record<string, any>,
 *   serialized: string,
 *   artifactPath?: string
 * }} params
 */
export function buildManifest(params) {
  const manifest = {
    schemaVersion: "1.0.0",
    artifact: params.artifactPath ?? "results/latest.json",
    generatedAt: params.doc.measured_at,
    attestationStatus: params.doc.attestation_status,
    digests: {
      fileSha256: sha256Digest(params.serialized),
      canonicalSha256: sha256Digest(canonicalJson(params.doc)),
      documentSha256: params.doc.sha256,
    },
    witness: params.doc.witness,
  };
  assertNoInternalLeaks(manifest, "results/manifest.json");
  return manifest;
}

/**
 * Executes the full open benchmark witness pipeline.
 *
 * @param {{
 *   resultsPath?: string,
 *   manifestPath?: string,
 *   apiUrl?: string,
 *   apiKey?: string,
 *   measurementsPath?: string,
 *   fetchImpl?: typeof globalThis.fetch,
 *   env?: NodeJS.ProcessEnv
 * }} [options]
 */
export async function runBenchmarkWitness(options = {}) {
  const env = options.env ?? process.env;
  const resultsPath = path.resolve(options.resultsPath ?? "results/latest.json");
  const manifestPath = path.resolve(options.manifestPath ?? "results/manifest.json");
  const apiUrl = options.apiUrl ?? env.GROV_API_URL ?? DEFAULT_GROV_API_URL;
  const apiKey = options.apiKey ?? env.GROV_API_KEY;

  if (!apiKey && !options.measurementsPath) {
    throw new Error(
      "GROV_API_KEY is required to run live public benchmarks against the grov API. " +
        "Set GROV_API_KEY=<your-key> or pass --check-existing to verify results/latest.json.",
    );
  }

  const baselineDoc = JSON.parse(fs.readFileSync(resultsPath, "utf8"));

  // 1. Fetch live NIST Randomness Beacon v2 pulse as an unforgeable freshness anchor
  const freshness = await fetchFreshnessPulse({ fetchImpl: options.fetchImpl });

  // 2. Collect measurements either from live public API or supplied measurements file
  let measurements = { suites: {}, renderQuadrant: {} };
  if (options.measurementsPath) {
    measurements = JSON.parse(fs.readFileSync(path.resolve(options.measurementsPath), "utf8"));
  } else {
    for (const suite of BENCHMARK_SUITES) {
      const response = await executePublicSuite({
        apiUrl,
        apiKey,
        suite,
        freshnessNonce: freshness.outputValue,
        fetchImpl: options.fetchImpl,
      });
      if (suite.id === "sandbox-render-quadrant") {
        measurements.renderQuadrant = response.results ?? response;
      } else {
        measurements.suites[suite.id] = response.results ?? response;
      }
    }
  }

  const serverUrl = env.GITHUB_SERVER_URL ?? "https://github.com";
  const repo = env.GITHUB_REPOSITORY ?? "grov-sh/benchmarks";
  const runId = env.GITHUB_RUN_ID ?? null;
  const workflowContext = {
    repository: repo,
    workflow: ".github/workflows/witness-benchmarks.yml",
    runId,
    runUrl: runId ? `${serverUrl}/${repo}/actions/runs/${runId}` : null,
    commitSha: env.GITHUB_SHA ?? null,
  };

  const { doc, serialized } = buildWitnessDocument({
    baselineDoc,
    measurements,
    freshness,
    workflowContext,
  });

  const manifest = buildManifest({
    doc,
    serialized,
    artifactPath: "results/latest.json",
  });

  fs.mkdirSync(path.dirname(resultsPath), { recursive: true });
  fs.writeFileSync(resultsPath, serialized, "utf8");
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  return { doc, manifest, resultsPath, manifestPath };
}

function parseCliArgs(argv) {
  const opts = {
    checkExisting: false,
    resultsPath: "results/latest.json",
    manifestPath: "results/manifest.json",
    measurementsPath: undefined,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check-existing") {
      opts.checkExisting = true;
    } else if (arg === "--results" && argv[i + 1]) {
      opts.resultsPath = argv[++i];
    } else if (arg === "--manifest" && argv[i + 1]) {
      opts.manifestPath = argv[++i];
    } else if (arg === "--from-measurements" && argv[i + 1]) {
      opts.measurementsPath = argv[++i];
    }
  }
  return opts;
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCli) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.checkExisting) {
    try {
      const report = verifyResultsFile({ resultsPath: opts.resultsPath });
      console.log(
        `[bench] OK (--check-existing): ${opts.resultsPath} verified (${report.documentSha256}, 0 leaks).`,
      );
    } catch (err) {
      console.error(
        `[bench] FAILED (--check-existing): ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exit(1);
    }
  } else {
    runBenchmarkWitness(opts)
      .then(({ doc, manifest }) => {
        console.log("[bench] OK: witness benchmark run completed");
        console.log(`  Measured at:      ${doc.measured_at}`);
        console.log(`  NIST pulse:       #${doc.witness.freshness.pulseIndex} (${doc.witness.freshness.timeStamp})`);
        console.log(`  Document SHA-256: ${manifest.digests.documentSha256}`);
        console.log(`  File SHA-256:     ${manifest.digests.fileSha256}`);
      })
      .catch((err) => {
        console.error(`[bench] FAILED: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      });
  }
}
