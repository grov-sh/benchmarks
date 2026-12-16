export const NIST_BEACON_URL = "https://beacon.nist.gov/beacon/2.0/pulse/last";

const HEX_128_RE = /^[0-9a-fA-F]{128}$/;

/**
 * Validates and normalizes a NIST Randomness Beacon v2 pulse response.
 *
 * @param {unknown} payload
 * @returns {{
 *   source: "nist-randomness-beacon-v2",
 *   uri: string,
 *   timeStamp: string,
 *   outputValue: string,
 *   pulseIndex: number,
 *   chainIndex?: number,
 *   certificateId?: string
 * }}
 */
export function parseNistBeaconPulse(payload) {
  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid NIST Randomness Beacon payload: expected JSON object");
  }
  const pulse =
    "pulse" in payload && payload.pulse && typeof payload.pulse === "object"
      ? payload.pulse
      : payload;

  const uri = typeof pulse.uri === "string" ? pulse.uri.trim() : "";
  const timeStamp = typeof pulse.timeStamp === "string" ? pulse.timeStamp.trim() : "";
  const outputValue = typeof pulse.outputValue === "string" ? pulse.outputValue.trim() : "";
  const pulseIndex = Number(pulse.pulseIndex);

  if (!uri || !uri.startsWith("https://beacon.nist.gov/")) {
    throw new Error(`Invalid NIST beacon uri: ${uri || "<empty>"}`);
  }
  if (!timeStamp || Number.isNaN(Date.parse(timeStamp))) {
    throw new Error(`Invalid NIST beacon timeStamp: ${timeStamp || "<empty>"}`);
  }
  if (!HEX_128_RE.test(outputValue)) {
    throw new Error("Invalid NIST beacon outputValue: expected 128-character hex SHA-512 output");
  }
  if (!Number.isInteger(pulseIndex) || pulseIndex < 0) {
    throw new Error(`Invalid NIST beacon pulseIndex: ${String(pulse.pulseIndex)}`);
  }

  const normalized = {
    source: "nist-randomness-beacon-v2",
    uri,
    timeStamp,
    outputValue: outputValue.toLowerCase(),
    pulseIndex,
  };

  if (Number.isInteger(pulse.chainIndex) && pulse.chainIndex >= 0) {
    normalized.chainIndex = pulse.chainIndex;
  }
  if (typeof pulse.certificateId === "string" && pulse.certificateId.trim().length > 0) {
    normalized.certificateId = pulse.certificateId.trim().toLowerCase();
  }

  return normalized;
}

/**
 * Fetches the latest live pulse from the NIST Randomness Beacon v2.
 * Embedding this unguessable, publicly archived pulse at benchmark start time
 * proves the run could not have been pre-computed before `timeStamp`.
 *
 * @param {{
 *   url?: string,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof globalThis.fetch
 * }} [options]
 */
export async function fetchFreshnessPulse(options = {}) {
  const url = options.url ?? NIST_BEACON_URL;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  if (typeof fetchImpl !== "function") {
    throw new Error("fetch implementation is unavailable in this Node runtime");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "grov-sh-benchmarks-witness/1.0",
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(
        `NIST Randomness Beacon request failed: HTTP ${response.status} ${response.statusText || ""}`.trim(),
      );
    }

    const json = await response.json();
    return parseNistBeaconPulse(json);
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error(`NIST Randomness Beacon request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
