// Must stay byte-identical to canonicalize() in
// electron/license/licenseService.ts — this is what the customer app
// re-derives and verifies the signature against. Only the fields the
// customer verifier actually knows about are included here; extra
// convenience fields (customerName, validFrom) ride along in the .license
// file but are intentionally NOT part of the signed payload, so the
// customer app needs zero changes to accept licenses from this tool.
function canonicalize(license) {
  const ordered = {
    customerId: license.customerId,
    expiresAt: license.expiresAt,
    games: [...license.games].sort(),
    issuedAt: license.issuedAt,
    licenseId: license.licenseId,
    machineId: license.machineId,
    plan: license.plan,
  };
  return JSON.stringify(ordered);
}

module.exports = { canonicalize };
