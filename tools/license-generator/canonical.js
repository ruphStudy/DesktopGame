// Must stay byte-identical to canonicalize() in
// electron/license/licenseService.ts — this is what the customer app
// re-derives and verifies the signature against. Only the fields the
// customer verifier actually knows about are included here; extra
// convenience fields (customerName, validFrom) ride along in the .license
// file but are intentionally NOT part of the signed payload, so the
// customer app needs zero changes to accept licenses from this tool.
//
// formatVersion 2 additionally signs validFrom and graceDays (and formatVersion itself, so a v2
// license cannot be downgraded to v1). Older desktop builds only understand v1.
function canonicalize(license) {
  if (license.formatVersion === 2) {
    return JSON.stringify({
      customerId: license.customerId,
      expiresAt: license.expiresAt,
      formatVersion: 2,
      games: [...license.games].sort(),
      graceDays: license.graceDays ?? 0,
      issuedAt: license.issuedAt,
      licenseId: license.licenseId,
      machineId: license.machineId,
      plan: license.plan,
      validFrom: license.validFrom,
    });
  }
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
