// Internal-only offline license generator. NOT part of the customer
// Electron app — never import/bundle this into src/ or electron/.
//
// One-time setup:
//   node keygen.js
//   (then paste keys/public-key.pem into electron/license/publicKey.ts)
//
// Usage (1 month from valid-from):
//   node generate.js --customerId CUST001 --customerName "Acme Arcade" \
//     --machineId A92F71CD82AB --plan PREMIUM \
//     --games SPINNER,HORSE_RACING,LUCKY_CARD \
//     --validFrom 2026-08-26 --months 1
//
// Options: --graceDays N (0-30, default 0, signed; v2 only)
//          --format 1  (legacy unsigned-validFrom format for desktop builds older than v2)
//
// Usage (custom expiry / renewal):
//   node generate.js --customerId CUST001 --machineId A92F71CD82AB \
//     --games SPINNER --validFrom 2026-08-26 --expiresAt 2026-12-31

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { canonicalize } = require("./canonical");

const KEYS_DIR = path.join(__dirname, "keys");
const PRIVATE_KEY_PATH = path.join(KEYS_DIR, "private-key.pem");
const OUTPUT_DIR = path.join(__dirname, "output");

const VALID_GAMES = ["SPINNER", "HORSE_RACING", "LUCKY_CARD"];
const DAY_MS = 24 * 60 * 60 * 1000;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      args[key] = true;
    } else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

// Every date is handled as a pure calendar date in UTC (never local time),
// so results are deterministic regardless of the machine's timezone and
// never shift by a day around midnight.
function parseDateOnlyUTC(dateStr, label) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || "");
  if (!match) fail(`${label} must be in YYYY-MM-DD format, got "${dateStr}".`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  if (Number.isNaN(ms)) fail(`${label} is not a valid date.`);
  return ms;
}

function endOfDayUTC(startOfDayMs) {
  return startOfDayMs + DAY_MS - 1;
}

// Adds `months` calendar months, clamping the day into the target month
// (e.g. Jan 31 + 1 month -> Feb 28/29, never rolls into March).
function addMonthsClamped(baseMs, months) {
  const d = new Date(baseMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const targetMonthIndex = month + months;
  const lastDayOfTargetMonth = new Date(Date.UTC(year, targetMonthIndex + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);
  return Date.UTC(year, targetMonthIndex, clampedDay);
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  const customerId = typeof args.customerId === "string" ? args.customerId.trim() : "";
  const customerName = typeof args.customerName === "string" ? args.customerName.trim() : "";
  const machineId = typeof args.machineId === "string" ? args.machineId.trim() : "";
  const plan = typeof args.plan === "string" ? args.plan.trim() : "PREMIUM";
  const gamesArg = typeof args.games === "string" ? args.games : "";
  const validFromArg = typeof args.validFrom === "string" ? args.validFrom : "";
  const licenseId = typeof args.licenseId === "string" ? args.licenseId.trim() : crypto.randomUUID();

  if (!customerId) fail("--customerId is required.");
  if (!machineId) fail("--machineId is required.");
  if (!gamesArg) fail("--games is required (comma-separated, e.g. SPINNER,HORSE_RACING).");
  if (!validFromArg) fail("--validFrom is required (YYYY-MM-DD).");
  if (!fs.existsSync(PRIVATE_KEY_PATH)) {
    fail(`No signing key found at ${PRIVATE_KEY_PATH}. Run "node keygen.js" once first.`);
  }

  const games = gamesArg
    .split(",")
    .map((g) => g.trim().toUpperCase())
    .filter(Boolean);
  if (games.length === 0) fail("At least one game must be enabled.");
  for (const game of games) {
    if (!VALID_GAMES.includes(game)) fail(`Unknown game "${game}". Valid games: ${VALID_GAMES.join(", ")}.`);
  }

  const validFromMs = parseDateOnlyUTC(validFromArg, "--validFrom");

  let expiresAtMs;
  if (typeof args.expiresAt === "string") {
    expiresAtMs = endOfDayUTC(parseDateOnlyUTC(args.expiresAt, "--expiresAt"));
  } else {
    const months = args.months !== undefined ? Number(args.months) : 1;
    if (!Number.isFinite(months) || months <= 0) fail("--months must be a positive number.");
    expiresAtMs = addMonthsClamped(validFromMs, months) - 1;
  }

  if (expiresAtMs <= validFromMs) fail("Expiry date must be after the valid-from date.");

  const formatVersion = args.format === undefined ? 2 : Number(args.format);
  if (formatVersion !== 1 && formatVersion !== 2) fail("--format must be 1 or 2.");
  const graceDays = args.graceDays === undefined ? 0 : Number(args.graceDays);
  if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > 30) fail("--graceDays must be a whole number from 0 to 30.");
  if (formatVersion === 1 && graceDays > 0) fail("--graceDays needs --format 2.");

  const privateKeyPem = fs.readFileSync(PRIVATE_KEY_PATH, "utf-8");

  const nowIso = new Date().toISOString();
  const expiresAtIso = new Date(expiresAtMs).toISOString();

  // Only the fields the customer verifier canonicalizes/signs over.
  const signedFields = {
    licenseId,
    customerId,
    machineId,
    issuedAt: nowIso,
    expiresAt: expiresAtIso,
    plan,
    games,
    ...(formatVersion === 2 ? { formatVersion: 2, validFrom: new Date(validFromMs).toISOString(), graceDays } : {}),
  };

  const signer = crypto.createSign("RSA-SHA256");
  signer.update(canonicalize(signedFields));
  signer.end();
  const signature = signer.sign(privateKeyPem, "base64");

  // Extra convenience fields (customerName, validFrom) ride along for the
  // customer's own reference but are not part of the signed payload.
  const outputPayload = {
    licenseId,
    customerId,
    customerName,
    machineId,
    issuedAt: nowIso,
    validFrom: new Date(validFromMs).toISOString(),
    expiresAt: expiresAtIso,
    plan,
    games,
    ...(formatVersion === 2 ? { formatVersion: 2, graceDays } : {}),
    signature,
  };

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const expiryDate = new Date(expiresAtMs);
  const fileName = `GAMEZONE-${customerId}-${expiryDate.getUTCFullYear()}-${String(
    expiryDate.getUTCMonth() + 1,
  ).padStart(2, "0")}.license`;
  const outputPath = path.join(OUTPUT_DIR, fileName);

  fs.writeFileSync(outputPath, JSON.stringify(outputPayload, null, 2));

  console.log(`License generated: ${outputPath}`);
  console.log(`  Customer: ${customerId}${customerName ? ` (${customerName})` : ""}`);
  console.log(`  Machine:  ${machineId}`);
  console.log(`  Valid:    ${outputPayload.validFrom} -> ${outputPayload.expiresAt}`);
  console.log(`  Games:    ${games.join(", ")}`);
}

main();
