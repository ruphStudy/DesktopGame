// UI PREVIEW ONLY (development). Renders the real Online Spinner stage against the in-memory
// PreviewController. Loaded only when UI_PREVIEW is true (never in a `vite build`).
import { useEffect, useMemo, useState } from "react";
import { useControllerState } from "../../../../online/useOnlineSpinner";
import { OnlineGame } from "../OnlineSpinner";
import { PreviewController, asController } from "./mockController";

const bar: React.CSSProperties = {
  position: "fixed", top: 6, left: "50%", transform: "translateX(-50%)", zIndex: 1000,
  display: "flex", alignItems: "center", gap: 4, padding: "3px 6px", borderRadius: 8,
  background: "rgba(10,10,20,.82)", color: "#fff", font: "600 11px system-ui, sans-serif",
  boxShadow: "0 2px 8px rgba(0,0,0,.5)", flexWrap: "wrap", maxWidth: "96vw",
};
const tag: React.CSSProperties = { background: "#e0115f", padding: "2px 6px", borderRadius: 5, letterSpacing: 1, fontWeight: 800 };
const btn: React.CSSProperties = { font: "inherit", padding: "2px 6px", borderRadius: 5, border: "1px solid #556", background: "#22263a", color: "#fff", cursor: "pointer" };

export default function PreviewSpinner() {
  const mock = useMemo(() => new PreviewController(), []);
  const controller = useMemo(() => asController(mock), [mock]);
  const state = useControllerState(controller);
  const [open, setOpen] = useState(false);
  const [, bump] = useState(0);
  useEffect(() => {
    mock.start();
    return () => mock.stop();
  }, [mock]);
  if (!state) return null;
  const connected = state.connection === "CONNECTED";

  return (
    <>
      <OnlineGame controller={controller} state={state} onBack={() => undefined} onSettings={() => undefined} />
      <div style={bar} role="note" aria-label="UI preview controls">
        <span style={tag} title="Development UI preview: mock data, no backend, no real transactions">UI PREVIEW</span>
        <button type="button" style={btn} onClick={() => setOpen((v) => !v)}>{open ? "Hide" : "Controls"}</button>
        {open && (
          <>
            <button type="button" style={btn} onClick={() => mock.placeSampleBids()}>Sample bids</button>
            <button type="button" style={btn} onClick={() => mock.lockNow()}>Lock now</button>
            <button type="button" style={btn} onClick={() => mock.spinTo("win")}>Spin · win</button>
            <button type="button" style={btn} onClick={() => mock.spinTo("lose")}>Spin · lose</button>
            <select style={btn} value="" onChange={(e) => e.target.value && mock.spinTo(Number(e.target.value))}>
              <option value="">Spin to…</option>
              {Array.from({ length: 10 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
            </select>
            <button type="button" style={btn} onClick={() => mock.setConnection(connected ? "DISCONNECTED" : "CONNECTED")}>{connected ? "Disconnect" : "Reconnect"}</button>
            <button type="button" style={btn} onClick={() => mock.setConnection("CONNECTING")}>Connecting</button>
            <button type="button" style={btn} onClick={() => mock.setBalance(30)}>Low balance</button>
            <button type="button" style={btn} onClick={() => mock.setBalance(25_000)}>Reset balance</button>
            <button type="button" style={btn} onClick={() => { mock.historyFails = !mock.historyFails; bump((x) => x + 1); }}>History error: {mock.historyFails ? "on" : "off"}</button>
          </>
        )}
      </div>
    </>
  );
}
