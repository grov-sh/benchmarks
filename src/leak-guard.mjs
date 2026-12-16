import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LEAK_GUARD_SALT = "grov-public-leak-guard-v11:";

/**
 * Computes the domain-separated SHA-256 digest of a normalized forbidden term.
 * Storing salted digests instead of raw internal strings ensures this public
 * witness repository never discloses internal infrastructure, hardware,
 * runtime, or unit-economics details even in its own guard source code.
 *
 * @param {string} term
 * @returns {string}
 */
export function hashLeakTerm(term) {
  return crypto
    .createHash("sha256")
    .update(`${LEAK_GUARD_SALT}${String(term).toLowerCase().trim()}`)
    .digest("hex");
}

/**
 * Hashed denylist of 58 forbidden internal terms across cloud providers,
 * instance SKUs, regions, CPU microarchitectures, kernel/storage/hypervisor
 * internals, I/O networking, topology, SIMD extensions, internal codenames,
 * simulator internals, fleet sizing, and unit economics.
 */
export const FORBIDDEN_PUBLIC_TERMS = Object.freeze([
  Object.freeze({ id: "cloud-01", category: "cloud_provider", digest: "f3fefdb1d5fed9e68761221b3c9c57670abd259c329e697329c99e0043fec43e" }),
  Object.freeze({ id: "cloud-02", category: "cloud_provider", digest: "4f472f6ec659c49be184045139c002b21e9549980aa64f1630763d886dea859a" }),
  Object.freeze({ id: "sku-01", category: "instance_sku", digest: "08814614813afb661675061c1c41d8cd71569060b0a5626347839b78b9d63dfe" }),
  Object.freeze({ id: "sku-02", category: "instance_sku", digest: "cb58b79a06d6d493a1044b26ed67811b18b6298109da9b043f114d41d47e9d77" }),
  Object.freeze({ id: "sku-03", category: "instance_sku", digest: "a31efb2adbd2b75e1433fd0ad4712b1cd49f06bcf7b00f6d1212304278bee9b6" }),
  Object.freeze({ id: "sku-04", category: "instance_sku", digest: "99c7b2954d58d38a518e0f9cd6aa7b55d88aa50eecf222b39164106cd3040010" }),
  Object.freeze({ id: "infra-01", category: "infrastructure", digest: "371f6f7f0df419699dcaa1dd68d756d677da50d3438dfff2c034b577096f50e0" }),
  Object.freeze({ id: "infra-02", category: "infrastructure", digest: "dfdfafffcd5cfc5b9894a48fc6b169a059eca3fc5a5198cb3511a841037cad95" }),
  Object.freeze({ id: "region-01", category: "region", digest: "be226088cf5002be4f27c88d11783edd4171ae6407bc409136cca9be6b98fb58" }),
  Object.freeze({ id: "region-02", category: "region", digest: "72e2185a9bbcf9e1e7c23fa01aed424cf1c3331d6ba8372514864f9ea8424352" }),
  Object.freeze({ id: "cpu-01", category: "cpu_microarch", digest: "25d81f1514b68a140a0aa0c4b6818e4053c90cac4ed36f3d4a690f1bdf9dde73" }),
  Object.freeze({ id: "cpu-02", category: "cpu_microarch", digest: "66e79a2c3bb9ba7097b14764845b867f8e7dd21ed591720f5e31b1530003c69e" }),
  Object.freeze({ id: "cpu-03", category: "cpu_microarch", digest: "069c3fabf9b2d7853de6fa4f4881167e60e6cd242ef85e7a7b39c54d294b407f" }),
  Object.freeze({ id: "cpu-04", category: "cpu_microarch", digest: "1e8f513a92fed7b4c1d63b6443b5395dd93a65f589d343c34ee323c49f5a709a" }),
  Object.freeze({ id: "cpu-05", category: "cpu_microarch", digest: "2ca9d2c3a04711135ecce6dcc34f39c454e8145a1f897daa08b7b407dec1cfe0" }),
  Object.freeze({ id: "cpu-06", category: "cpu_microarch", digest: "885dfb089a3417456d6b1cd7f1ad0c46117d8ba5d57ca63f6764b15c57491cdc" }),
  Object.freeze({ id: "cpu-07", category: "cpu_microarch", digest: "563be3503b795c344c494fc5527026257b1ba623e3eccff7665f291e17a7d764" }),
  Object.freeze({ id: "kernel-01", category: "kernel_storage", digest: "d5b6e0fb6b2a619ce85e1f60c17238118ecf62f6e04e7a623335bda317dc3031" }),
  Object.freeze({ id: "kernel-02", category: "kernel_storage", digest: "3e2d6921329a733e5d471753949b35b94373c6bf56418ad788a184b788ce6694" }),
  Object.freeze({ id: "kernel-03", category: "kernel_storage", digest: "b8b05b6498965b648ab60126d915690203fd8334d90ef3f7a2b71bb96bb2bbc0" }),
  Object.freeze({ id: "kernel-04", category: "kernel_storage", digest: "55a8fe26174d1b8f081bb6e15760be544773a3b3b0243d6f0368b0d3322d9586" }),
  Object.freeze({ id: "kernel-05", category: "kernel_storage", digest: "1a3aa0ff248e69bf7c2e4d685df26bb80d0369a77835f9a1722afb4167982a9e" }),
  Object.freeze({ id: "kernel-06", category: "kernel_storage", digest: "fe2532cd84dbef8536e0d12b49ad561de4c7b2d6b240c5b34ec1927d979dc466" }),
  Object.freeze({ id: "kernel-07", category: "kernel_storage", digest: "2e26de5f698a11161d10e935c886440601ef901fbb0de3bbb66fce9848b75d84" }),
  Object.freeze({ id: "kernel-08", category: "kernel_storage", digest: "5cfe0b97a8c6cb4e633dc8a0bb6620ab828389e012b80bdffaddf90e0a39bd7e" }),
  Object.freeze({ id: "virt-01", category: "hypervisor", digest: "0f54483a40651a1e0c3e66be43f1216c045a2ec07e3441a06bb252975984891a" }),
  Object.freeze({ id: "virt-02", category: "hypervisor", digest: "44217376796fa762e48d61651176e9ab3198ce31db2b6bef64cc2bfef605a7af" }),
  Object.freeze({ id: "virt-03", category: "hypervisor", digest: "3e91911d90a83bd3d4fcc00e3e29a563357fd229074202f2b79d1c0dadcc42a8" }),
  Object.freeze({ id: "io-01", category: "io_networking", digest: "7a93e0816279c2eb7db4184733d1ea03793480935828a6bb8361a9734e2186b8" }),
  Object.freeze({ id: "io-02", category: "io_networking", digest: "e701c5f4f6b995be7dfe238f6142e77fa5abf3792e3ac6f10e5499967a8131c9" }),
  Object.freeze({ id: "io-03", category: "io_networking", digest: "64e23b64ec1deba65b559200aa033db577f7936bd4dd08fa05f7d01a7a6324d8" }),
  Object.freeze({ id: "io-04", category: "io_networking", digest: "63780ee9e3a025999a3629ec416800cc7dc6581b583b62de744677844992ff92" }),
  Object.freeze({ id: "io-05", category: "io_networking", digest: "3c97e332fbdf7a97fe129190d1525ea2d98b13bde3409962b42cc74dbb2b19c4" }),
  Object.freeze({ id: "topo-01", category: "cpu_topology", digest: "d289a26f98c151782f428053635a071802824ea1e4d11e2fbf206ce26901d36b" }),
  Object.freeze({ id: "topo-02", category: "cpu_topology", digest: "bc55a1ce5eeb6a373301e1c0506d2242962ffe31d65610019f3430adc11c9590" }),
  Object.freeze({ id: "topo-03", category: "cpu_topology", digest: "7a6022c4f5db8c86f8091c12d67905b9369a93909723a52ac60887f6820c4c01" }),
  Object.freeze({ id: "topo-04", category: "cpu_topology", digest: "278ad6d86483acd9c7d6dd752385e4257e850f28788bbb2931b57eeb968ac3d6" }),
  Object.freeze({ id: "simd-01", category: "simd", digest: "4d7b26023c015608b7d813bee70e5977dc4fa92828f65ef326109b562296b8a6" }),
  Object.freeze({ id: "simd-02", category: "simd", digest: "16e257df030aa78f9c6cf95695380c07c5cecf5f0e18c843bc3117007e2aafba" }),
  Object.freeze({ id: "simd-03", category: "simd", digest: "0a5b4c4ebde6f21b0d395293eb922737ed6c86d090a1fe87a1dcae8df4dd4001" }),
  Object.freeze({ id: "simd-04", category: "simd", digest: "a0b1eb326b1b4dd06916f4d8854660f7568bcf27773c30166ac60c3a86f44c52" }),
  Object.freeze({ id: "internal-01", category: "internal_codename", digest: "87549ca9a46443788f78feeb65e6c06b7ed44980870bda376d1a2c448cb5f95b" }),
  Object.freeze({ id: "internal-02", category: "internal_codename", digest: "8f99d208f161b4a806227314afd39430513d18bbe17008a8ebd5a8d3303f6281" }),
  Object.freeze({ id: "apple-01", category: "simulator_internals", digest: "aaf950d51aa6bd92319c4cd21a58a7b51f5231fa8bfb3be407c2fba08ed43983" }),
  Object.freeze({ id: "apple-02", category: "simulator_internals", digest: "018cee3c2ef22dff6349b2d933c35d829bac5cce8caa5a124eac9e38148a1a8a" }),
  Object.freeze({ id: "apple-03", category: "simulator_internals", digest: "3d29eef94b9528dd17199569c1c93d8f867c32b4d8eab3cda4e5ebb1c1fd450d" }),
  Object.freeze({ id: "apple-04", category: "simulator_internals", digest: "a382295f9c574b95ebbcb6bcdb75b1227242bcadc3d2f8e66ea31d6ee19c2db4" }),
  Object.freeze({ id: "apple-05", category: "simulator_internals", digest: "2d3ed0a8d69eb871bc81a87401a789bfbba2fd0af8d5d00cf70e68778e97797b" }),
  Object.freeze({ id: "apple-06", category: "simulator_internals", digest: "4728eefce541448fe320f51231100a2133992208d699e8eac749059d6671298c" }),
  Object.freeze({ id: "apple-07", category: "simulator_internals", digest: "cc130eb26a707fb1cf53182a78a2927f8be064c26763a7a7f0f58ea4deafd7c3" }),
  Object.freeze({ id: "econ-01", category: "unit_economics", digest: "8ef701cbb7a418f6b45d336d5c5980b7d55ff4e63d082d14b4eedde4963b1533" }),
  Object.freeze({ id: "econ-02", category: "unit_economics", digest: "cc48a53100dbf13d33c5e40fda7253f09c2f1baefde5261f65564d233722df81" }),
  Object.freeze({ id: "econ-03", category: "unit_economics", digest: "5cdc08be7ba07f4705610b7445245724c8a3cd37c60e9edb09ec308c139bf902" }),
  Object.freeze({ id: "econ-04", category: "fleet_sizing", digest: "d5b734407e3dbdd26128ceda3962947e60ee57a79d6d9c494745c25cf5a4ad2e" }),
  Object.freeze({ id: "econ-05", category: "fleet_sizing", digest: "4a2be5bf7422d2280e801c31e14cb9320e224f8f4d6902ed1cfe5f4850a99a9a" }),
  Object.freeze({ id: "econ-06", category: "fleet_sizing", digest: "4f797c8dc81f19de1e92a0d6c23ed7ead0559d8c142b619711a0ce46092703ce" }),
  Object.freeze({ id: "econ-07", category: "fleet_sizing", digest: "fc3e4fafa8b31364e859cd8bdd2e296e3c90d990ac9b84f31f79d63ebe384979" }),
  Object.freeze({ id: "econ-08", category: "unit_economics", digest: "9d89e2193b33d33833301084b02cdf89390bd3ab93873dd51d236815898393fb" }),
]);

const DEFAULT_DIGEST_INDEX = new Map(
  FORBIDDEN_PUBLIC_TERMS.map((entry) => [entry.digest, entry]),
);

/**
 * Extracts normalized lowercased candidate tokens, compounds, prefix-hyphens,
 * singularized forms, and 2-word bigrams from arbitrary text.
 *
 * @param {string} text
 * @returns {Set<string>}
 */
export function extractCandidateTokens(text) {
  const lower = String(text).toLowerCase();
  const candidates = new Set();

  // 1. Underscore-preserving tokens (e.g. kernel syscalls / flags)
  for (const match of lower.matchAll(/[a-z0-9_]+/g)) {
    candidates.add(match[0]);
  }

  // 2. Pure alphanumeric tokens + singularized forms + adjacent bigrams
  const words = [];
  for (const match of lower.matchAll(/[a-z0-9]+/g)) {
    const word = match[0];
    words.push(word);
    candidates.add(word);
    if (word.length >= 5 && word.endsWith("s")) {
      candidates.add(word.slice(0, -1));
    }
  }
  for (let i = 0; i + 1 < words.length; i += 1) {
    candidates.add(`${words[i]} ${words[i + 1]}`);
  }

  // 3. Standalone prefix-hyphen tokens (e.g. `x4-` at word boundary)
  for (const match of lower.matchAll(/(?:^|[^a-z0-9])([a-z0-9]+-)/g)) {
    candidates.add(match[1]);
  }

  // 4. Hyphenated & comma-formatted compounds (including region/SKU prefixes)
  for (const match of lower.matchAll(/[a-z0-9]+(?:[-,][a-z0-9]+)+/g)) {
    const compound = match[0];
    candidates.add(compound);
    if (compound.includes("-")) {
      const parts = compound.split("-");
      candidates.add(`${parts[0]}-`);
      for (let i = 0; i + 1 < parts.length; i += 1) {
        const pair = `${parts[i]}-${parts[i + 1]}`;
        candidates.add(pair);
        const strippedDigits = `${parts[i]}-${parts[i + 1].replace(/\d+$/, "")}`;
        if (strippedDigits.length > parts[i].length + 1) {
          candidates.add(strippedDigits);
        }
      }
    }
  }

  return candidates;
}

/**
 * Scans text or JSON-serializable payload for forbidden internal terms.
 *
 * @param {unknown} input
 * @param {{ extraRules?: ReadonlyArray<{ id: string, category: string, digest: string } | string> }} [options]
 * @returns {Array<{ id: string, category: string }>}
 */
export function findInternalLeaks(input, options = {}) {
  const text =
    typeof input === "string"
      ? input
      : input === null || input === undefined
        ? ""
        : JSON.stringify(input);

  if (!text) return [];

  let digestIndex = DEFAULT_DIGEST_INDEX;
  if (Array.isArray(options.extraRules) && options.extraRules.length > 0) {
    digestIndex = new Map(DEFAULT_DIGEST_INDEX);
    options.extraRules.forEach((rule, idx) => {
      if (typeof rule === "string") {
        digestIndex.set(hashLeakTerm(rule), {
          id: `custom-${idx + 1}`,
          category: "custom",
          digest: hashLeakTerm(rule),
        });
      } else if (rule && typeof rule.digest === "string") {
        digestIndex.set(rule.digest, rule);
      }
    });
  }

  const found = new Map();
  const candidates = extractCandidateTokens(text);
  for (const token of candidates) {
    const digest = hashLeakTerm(token);
    const hit = digestIndex.get(digest);
    if (hit && !found.has(hit.id)) {
      found.set(hit.id, { id: hit.id, category: hit.category });
    }
  }

  return Array.from(found.values());
}

/**
 * Throws an error if any forbidden internal term is detected in `payload`.
 *
 * @param {unknown} payload
 * @param {string} [label]
 * @param {{ extraRules?: ReadonlyArray<{ id: string, category: string, digest: string } | string> }} [options]
 */
export function assertNoInternalLeaks(payload, label = "payload", options = {}) {
  const leaks = findInternalLeaks(payload, options);
  if (leaks.length > 0) {
    const summary = leaks.map((m) => `${m.id} (${m.category})`).join(", ");
    throw new Error(`Internal leak guard triggered in ${label}: matched ${summary}`);
  }
}

const SKIP_DIRS = new Set([".git", "node_modules"]);
const TEXT_EXTENSIONS = new Set([
  ".mjs",
  ".js",
  ".cjs",
  ".ts",
  ".json",
  ".md",
  ".txt",
  ".yml",
  ".yaml",
  ".sh",
  ".toml",
  ".csv",
  ".html",
  ".svg",
]);

/**
 * Recursively scans all text files in `rootDir` (with zero source exemptions).
 *
 * @param {string} rootDir
 * @returns {{ filesScanned: number, leaks: Array<{ file: string, matches: Array<{ id: string, category: string }> }> }}
 */
export function scanDirectoryForLeaks(rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const leaks = [];
  let filesScanned = 0;

  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        const isDotConfig =
          entry.name === ".gitignore" ||
          entry.name === "LICENSE" ||
          entry.name === "Dockerfile";
        if (!TEXT_EXTENSIONS.has(ext) && !isDotConfig) continue;
        const content = fs.readFileSync(fullPath, "utf8");
        filesScanned += 1;
        const matches = findInternalLeaks(content);
        if (matches.length > 0) {
          leaks.push({
            file: path.relative(resolvedRoot, fullPath),
            matches,
          });
        }
      }
    }
  }

  walk(resolvedRoot);
  return { filesScanned, leaks };
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCli) {
  const args = process.argv.slice(2);
  const scanIdx = args.indexOf("--scan");
  const targetDir = scanIdx !== -1 && args[scanIdx + 1] ? args[scanIdx + 1] : ".";
  const result = scanDirectoryForLeaks(targetDir);
  if (result.leaks.length > 0) {
    console.error(
      `[leak-guard] FAILED: found forbidden internal terms in ${result.leaks.length} file(s):`,
    );
    for (const item of result.leaks) {
      const desc = item.matches.map((m) => `${m.id}:${m.category}`).join(", ");
      console.error(`  - ${item.file}: ${desc}`);
    }
    process.exit(1);
  }
  console.log(
    `[leak-guard] OK: scanned ${result.filesScanned} files against ${FORBIDDEN_PUBLIC_TERMS.length} hashed rules (0 leaks).`,
  );
}
