import { Navigate, Outlet } from "react-router-dom";
import { useLicense } from "./LicenseContext";
import LicenseExpiryBanner from "./LicenseExpiryBanner";

/** Guards every protected route (Home, games, Settings) so none of them are
 * reachable by direct/manual navigation without a currently valid license —
 * Splash's own startup check only runs once at launch and doesn't stop
 * someone from typing a hash route straight in. Reads the single shared
 * LicenseContext rather than re-checking the license itself. */
function LicenseGate() {
  const { state } = useLicense();

  if (state.status === "checking") return null;
  if (state.status === "invalid") return <Navigate to="/login" replace />;
  return (
    <>
      <LicenseExpiryBanner />
      <Outlet />
    </>
  );
}

export default LicenseGate;
