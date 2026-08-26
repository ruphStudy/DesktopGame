// One-time signing key pair generator for the license generator.
//
//   node keygen.js          generate keys/private-key.pem + keys/public-key.pem
//                            (refuses to overwrite an existing key pair)
//   node keygen.js --force   overwrite an existing key pair (invalidates every
//                            license already issued with the old key — only
//                            do this deliberately)
//
// The private key never leaves this machine: it stays under keys/, which is
// git-ignored. Only the PUBLIC key's contents get copied into the customer
// app (electron/license/publicKey.ts).

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const KEYS_DIR = path.join(__dirname, "keys");
const PRIVATE_KEY_PATH = path.join(KEYS_DIR, "private-key.pem");
const PUBLIC_KEY_PATH = path.join(KEYS_DIR, "public-key.pem");

function main() {
  const force = process.argv.includes("--force");

  if (fs.existsSync(PRIVATE_KEY_PATH) && !force) {
    console.error(
      `A signing key pair already exists at ${KEYS_DIR}.\n` +
        "Re-running this would invalidate every license already issued with the old key.\n" +
        "Pass --force only if you are certain you want to replace it.",
    );
    process.exit(1);
  }

  fs.mkdirSync(KEYS_DIR, { recursive: true });

  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  fs.writeFileSync(PRIVATE_KEY_PATH, privateKey, { mode: 0o600 });
  fs.writeFileSync(PUBLIC_KEY_PATH, publicKey);

  console.log("Generated new signing key pair.");
  console.log(`  Private key: ${PRIVATE_KEY_PATH} (keep secret — never commit or ship this)`);
  console.log(`  Public key:  ${PUBLIC_KEY_PATH}`);
  console.log("\nNext: paste the PUBLIC key's contents into electron/license/publicKey.ts (LICENSE_PUBLIC_KEY_PEM).");
}

main();
