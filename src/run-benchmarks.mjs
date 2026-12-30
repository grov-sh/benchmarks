import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runGitHttpProbe } from "../harnesses/git-http-probe.mjs";
import { runPublicApiProbes } from "../harnesses/api-public-probe.mjs";
import { runSandboxLifecycleHarness } from "../harnesses/sandbox-lifecycle.mjs";
import { canonicalJson, computeBenchmarksDigest, sha256Digest } from "./canonical.mjs";
import { fetchFreshnessPulse } from "./freshness.mjs";
import { assertNoInternalLeaks } from "./leak-guard.mjs";
import { DEFAULT_OIDC_ISSUER, verifyResultsFile } from "./verify.mjs";

export const DEFAULT_GROV_API_URL = "https://api.grov.sh";

export const BENCHMARK_SUITES = Object.freeze([
  {
    id: "compute-ci-8vcpu",
    name: "Compute & CI (ci-router 5-Axis, 8-vCPU)",
    targets: [{ id: "grov", vcpus: 8 }],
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
    targets: [{ id: "grov", vcpus: 8 }],
  },
  {
    id: "forgemark",
    name: "Repository Throughput (entireio/forgemark)",
    targets: [{ id: "grov", vcpus: 8 }],
  },
  {
    id: "apple-builds-simulator",
    name: "macOS ARM64 Build",
    targets: [{ id: "grov", vcpus: 8 }],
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
 * Merges live measured results and public black-box probes into the canonical
 * public benchmark document schema, attaches NIST freshness proof and GitHub
 * workflow witness metadata, recomputes deterministic `sha256`, and enforces
 * zero internal leaks.
 *
 * @param {{
 *   baselineDoc: Record<string, any>,
 *   measurements?: Record<string, any>,
 *   livePublicProbes?: Record<string, any>,
 *   freshness: Record<string, any>,
 *   measuredAt?: string,
 *   workflowContext?: {
 *     repository?: string,
 *     workflow?: string,
 *     runId?: string | null,
 *     runUrl?: string | null,
 *     commitSha?: string | null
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
      if (!m || typeof m.renderMinutes !== "number" || typeof m.costCents !== "number") {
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
  const isWitnessRun = Boolean(wf.runId);
  const freshnessBeacon = params.freshness
    ? {
        pulseUri: params.freshness.uri,
        outputValue: params.freshness.outputValue,
        timestamp: params.freshness.timeStamp,
      }
    : undefined;

  const verification = {
    witness_repo: "https://github.com/grov-sh/benchmarks",
    mirror_repo: "https://grov.sh/grov/benchmarks",
    oidc_issuer: DEFAULT_OIDC_ISSUER,
    certificate_identity_regexp: "^https://github\\.com/grov-sh/benchmarks/",
    bundle_url: "https://grov.sh/benchmarks/latest.sigstore.json",
    slsa_provenance: isWitnessRun,
    freshness_source: "nist-randomness-beacon-v2",
    status: isWitnessRun ? "attested" : "local_reproduction",
    ...(freshnessBeacon ? { freshness_beacon: freshnessBeacon } : {}),
  };

  const nextDoc = {
    ...baseline,
    schemaVersion: "2.0.0",
    product: "grov",
    operator: "Keeta, Inc.",
    source: isWitnessRun ? "live" : "local_reproduction",
    status: "verified",
    attestation_status: isWitnessRun ? "attested" : "local_reproduction",
    cadence: "weekly",
    measured_at: measuredAt,
    apiEndpoint: baseline.apiEndpoint ?? "https://api.grov.sh/v1/benchmarks/latest",
    benchmarksUrl: baseline.benchmarksUrl ?? "https://grov.sh/benchmarks",
    jsonUrl: baseline.jsonUrl ?? "https://grov.sh/benchmarks/latest.json",
    verification,
    witness: {
      repository: wf.repository ?? "grov-sh/benchmarks",
      mirrorRepository: "grov/benchmarks",
      workflow: wf.workflow ?? ".github/workflows/witness-benchmarks.yml",
      oidcIssuer: DEFAULT_OIDC_ISSUER,
      runId: wf.runId ?? null,
      runUrl: wf.runUrl ?? null,
      commitSha: wf.commitSha ?? null,
      freshness: params.freshness,
    },
    ...(params.livePublicProbes ? { livePublicProbes: params.livePublicProbes } : {}),
    suites,
    renderQuadrant,
    sha256: "",
  };

  // Omit unverified loadtest scaffolds from serialized public JSON
  if (nextDoc.loadtest && nextDoc.loadtest.status !== "verified") {
    delete nextDoc.loadtest;
  }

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
 * Executes the full open benchmark witness pipeline:
 *   1. Fetches a live NIST Randomness Beacon v2 pulse (unforgeable freshness anchor).
 *   2. Executes public black-box HTTP and Git smart-HTTP probes against live grov.sh / api.grov.sh.
 *   3. Optionally executes authenticated `grov box` create/exec/delete probes when GROV_API_KEY is set.
 *   4. Writes leak-checked `results/latest.json`, `results/suites/live-public-probes.json`, and `results/manifest.json`.
 *
 * @param {{
 *   resultsPath?: string,
 *   manifestPath?: string,
 *   liveProbesPath?: string,
 *   measurementsPath?: string,
 *   apiKey?: string,
 *   skipLiveProbes?: boolean,
 *   fetchImpl?: typeof globalThis.fetch,
 *   env?: NodeJS.ProcessEnv
 * }} [options]
 */
export async function runBenchmarkWitness(options = {}) {
  const env = options.env ?? process.env;
  const resultsPath = path.resolve(options.resultsPath ?? "results/latest.json");
  const manifestPath = path.resolve(options.manifestPath ?? "results/manifest.json");
  const liveProbesPath = path.resolve(
    options.liveProbesPath ?? "results/suites/live-public-probes.json",
  );
  const apiKey = options.apiKey ?? env.GROV_API_KEY;

  const baselineDoc = JSON.parse(fs.readFileSync(resultsPath, "utf8"));

  // 1. Fetch live NIST Randomness Beacon v2 pulse as an unforgeable freshness anchor
  const freshness = await fetchFreshnessPulse({ fetchImpl: options.fetchImpl });

  // 2. Collect optional supplied suite measurements
  let measurements = { suites: {}, renderQuadrant: {} };
  if (options.measurementsPath) {
    measurements = JSON.parse(fs.readFileSync(path.resolve(options.measurementsPath), "utf8"));
  }

  // 3. Run real live public black-box verification probes
  let livePublicProbes = baselineDoc.livePublicProbes ?? null;
  if (!options.skipLiveProbes) {
    const publicApi = await runPublicApiProbes({ runs: 5, fetchImpl: options.fetchImpl });
    const gitHttp = runGitHttpProbe({ runs: 5, cloneRuns: 3 });
    const sandbox = await runSandboxLifecycleHarness({
      apiKey,
      execRuns: 5,
      fetchImpl: options.fetchImpl,
    });

    livePublicProbes = {
      measuredAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      runnerEnvironment: `${process.platform}/${process.arch} node ${process.version}`,
      publicApi,
      gitHttp,
      sandboxLifecycle: sandbox,
    };

    assertNoInternalLeaks(livePublicProbes, "live public probes");
    fs.mkdirSync(path.dirname(liveProbesPath), { recursive: true });
    fs.writeFileSync(liveProbesPath, `${JSON.stringify(livePublicProbes, null, 2)}\n`, "utf8");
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
    livePublicProbes,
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

  return { doc, manifest, livePublicProbes, resultsPath, manifestPath };
}

function parseCliArgs(argv) {
  const opts = {
    checkExisting: false,
    resultsPath: "results/latest.json",
    manifestPath: "results/manifest.json",
    liveProbesPath: "results/suites/live-public-probes.json",
    measurementsPath: undefined,
    skipLiveProbes: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check-existing") {
      opts.checkExisting = true;
    } else if (arg === "--results" && argv[i + 1]) {
      opts.resultsPath = argv[++i];
    } else if (arg === "--manifest" && argv[i + 1]) {
      opts.manifestPath = argv[++i];
    } else if (arg === "--live-probes-out" && argv[i + 1]) {
      opts.liveProbesPath = argv[++i];
    } else if (arg === "--from-measurements" && argv[i + 1]) {
      opts.measurementsPath = argv[++i];
    } else if (arg === "--skip-live-probes") {
      opts.skipLiveProbes = true;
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
        console.log(
          `  NIST pulse:       #${doc.witness.freshness.pulseIndex} (${doc.witness.freshness.timeStamp})`,
        );
        console.log(`  Document SHA-256: ${manifest.digests.documentSha256}`);
        console.log(`  File SHA-256:     ${manifest.digests.fileSha256}`);
      })
      .catch((err) => {
        console.error(`[bench] FAILED: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      });
  }
}
