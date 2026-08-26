import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import GlowText from "../../components/GlowText";
import NeonPanel from "../../components/NeonPanel";
import NeonButton from "../../components/NeonButton";
import { getMachineIdInfo, selectLicenseFile, importLicenseFile } from "./licenseClient";
import { describeLicenseError } from "../../types/license";
import { useLicense, EXPIRY_WARNING_DAYS } from "../../app/LicenseContext";

function basename(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

function Login() {
  const navigate = useNavigate();
  const { state, refresh } = useLicense();

  const [machineIdDisplay, setMachineIdDisplay] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importedFileName, setImportedFileName] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;

    getMachineIdInfo().then((info) => {
      if (!cancelled) setMachineIdDisplay(info?.display ?? null);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCopyMachineId() {
    if (!machineIdDisplay) return;
    try {
      await navigator.clipboard.writeText(machineIdDisplay);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can fail (permissions/non-secure context); the ID
      // stays visible on screen either way, so this is a soft failure.
    }
  }

  async function handleImportLicense() {
    setImportError(null);
    setImportedFileName(null);

    const filePath = await selectLicenseFile();
    if (!filePath) return;

    setImporting(true);
    const result = await importLicenseFile(filePath);
    setImporting(false);

    if (!result) {
      setImportError("License activation isn't available outside the desktop app.");
      return;
    }

    // Refresh the one shared license state instead of tracking a second,
    // separate copy of it just for this screen.
    await refresh();

    if (result.valid) {
      setImportedFileName(basename(filePath));
      navigate("/home");
    } else {
      setImportError(describeLicenseError(result.error));
    }
  }

  const isRenewal = state.status === "invalid" && state.license !== undefined;

  const statusHeadline =
    state.status === "checking"
      ? "Checking..."
      : state.status === "unavailable"
        ? "NO LICENSE"
        : state.status === "valid"
          ? "ACTIVE"
          : state.error === "NO_LICENSE"
            ? "NO LICENSE"
            : state.error === "EXPIRED"
              ? "EXPIRED"
              : state.error === "WRONG_MACHINE"
                ? "WRONG DEVICE"
                : state.error === "CLOCK_ROLLBACK"
                  ? "CLOCK CHANGE DETECTED"
                  : "INVALID LICENSE";

  const statusDetail =
    state.status === "valid"
      ? state.daysUntilExpiry <= EXPIRY_WARNING_DAYS
        ? `License expires in ${Math.max(state.daysUntilExpiry, 0)} day${state.daysUntilExpiry === 1 ? "" : "s"}.`
        : null
      : state.status === "invalid"
        ? describeLicenseError(state.error)
        : null;

  return (
    <div className="app-shell">
      <NeonPanel className="login-panel activation-panel">
        <GlowText as="h1" color="purple" className="app-title activation-title">
          Game Zone Activation
        </GlowText>

        <div className="activation-field">
          <span className="field-label">Machine ID</span>
          <div className="activation-machine-id-row">
            <span className="activation-machine-id">{machineIdDisplay ?? "Unavailable"}</span>
            {machineIdDisplay && (
              <button type="button" className="activation-copy-btn" onClick={handleCopyMachineId}>
                {copied ? "Copied" : "Copy"}
              </button>
            )}
          </div>
        </div>

        <div className="activation-field">
          <span className="field-label">License Status</span>
          <p className={"activation-status" + (state.status === "valid" ? " activation-status--valid" : "")}>
            {statusHeadline}
          </p>
          {statusDetail && <p className="activation-status-detail">{statusDetail}</p>}

          {state.status === "valid" && (
            <div className="activation-details">
              <span>Customer: {state.customerId}</span>
              <span>Plan: {state.plan}</span>
              <span>Valid Until: {new Date(state.expiresAt).toLocaleDateString()}</span>
              <span>Games: {state.games.length}</span>
            </div>
          )}

          {state.status === "invalid" && state.license && (
            <div className="activation-details">
              <span>Customer ID: {state.license.customerId}</span>
              <span>Machine ID: {machineIdDisplay ?? "Unavailable"}</span>
              <span>Expired On: {new Date(state.license.expiresAt).toLocaleString()}</span>
            </div>
          )}
        </div>

        {importError && <p className="field-error">{importError}</p>}
        {importedFileName && !importError && <p className="activation-status-detail">Imported: {importedFileName}</p>}

        <div className="activation-field">
          <span className="field-label">License File</span>
          <NeonButton color="purple" onClick={handleImportLicense} disabled={importing}>
            {importing ? "Importing..." : isRenewal ? "Import New License" : "Import License"}
          </NeonButton>
        </div>
      </NeonPanel>
    </div>
  );
}

export default Login;
