import { useEffect, useState } from "react";
import GamePageLayout from "../../components/GamePageLayout";
import GlowText from "../../components/GlowText";
import NeonButton from "../../components/NeonButton";
import NeonPanel from "../../components/NeonPanel";
import { loadSetting, saveSetting } from "../../game-engine/services/persistenceService";
import { ONLINE_SETTING_KEYS } from "../../online/config";
import type { TerminalStatus } from "../../types/electronApi";
import "../../online/online.css";

// Online-mode Settings (Sprint 7). Game settings are server-owned and read-only;
// only terminal connection and the local sound preference live here.
// Offline Settings (`Settings.tsx`) and its `spinner.*` keys are untouched.

function OnlineSettings() {
  const terminal = window.api?.terminal;
  const [status, setStatus] = useState<TerminalStatus | null>(null);
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [rules, setRules] = useState<{ ruleVersion: number; configVersion: number; engine: string; title: string; body: string } | null>(null);
  const [sound, setSound] = useState(true);

  const refresh = async () => {
    if (!terminal) return;
    const s = await terminal.getStatus();
    setStatus(s);
    setUrl(s.backendUrl);
    const r = await terminal.request("rules");
    setRules(r.ok ? (r as never) : null);
  };

  useEffect(() => {
    void refresh();
    void loadSetting(ONLINE_SETTING_KEYS.soundEnabled).then((v) => v !== null && setSound(v === "true"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveUrl = async () => {
    if (!terminal || !status) return;
    if (url !== status.backendUrl && status.activated && !window.confirm("Changing the game server removes this terminal's activation. Continue?")) return;
    const r = await terminal.setBackendUrl(url);
    setMessage(r.ok ? `Game server set to ${r.backendUrl}` : "Enter a valid http(s) address.");
    await refresh();
  };

  const deactivate = async () => {
    if (!terminal || !window.confirm("Remove this terminal's activation? A new activation code will be needed.")) return;
    await terminal.deactivate();
    setMessage("Activation removed.");
    await refresh();
  };

  const checkLicense = async () => {
    if (!terminal?.syncLicense) return;
    const r = await terminal.syncLicense();
    setMessage(
      !r.ok
        ? r.code === "NOT_ACTIVATED" ? "Activate the terminal first." : r.code === "NETWORK_ERROR" ? "Cannot reach the game server." : `License check failed (${r.code}).`
        : `${r.updated ? "Renewed license installed (applies on next start). " : ""}Server license: ${r.serverState.valid ? "valid" : `not valid (${String(r.serverState.reason ?? "").toLowerCase().replace(/_/g, " ")})`}.`,
    );
  };

  const toggleSound = () => {
    setSound(!sound);
    void saveSetting(ONLINE_SETTING_KEYS.soundEnabled, String(!sound));
  };

  return (
    <GamePageLayout title="Settings" color="gold">
      <NeonPanel className="settings-panel">
        <GlowText as="h2" color="blue" className="settings-panel__title">
          Online terminal
        </GlowText>
        {!terminal ? (
          <p>Online terminal bridge unavailable in this build.</p>
        ) : (
          <>
            <dl className="online-kv">
              <dt>Status</dt>
              <dd>{status?.activated ? `Activated${status.machineName ? ` as ${status.machineName}` : ""}` : "Not activated"}</dd>
              <dt>Machine ID</dt>
              <dd>{status?.machineIdDisplay}</dd>
              <dt>Secure credential storage</dt>
              <dd>{status?.encryptionAvailable ? "Available" : "Unavailable (activation not possible)"}</dd>
            </dl>
            <label className="online-field">
              Game server address
              <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} />
            </label>
            <div className="online-actions">
              <NeonButton color="blue" onClick={() => void saveUrl()}>Save address</NeonButton>
              {status?.activated && <NeonButton color="purple" onClick={() => void deactivate()}>Remove activation</NeonButton>}
              {status?.activated && terminal.syncLicense && <NeonButton color="gold" onClick={() => void checkLicense()}>Check license</NeonButton>}
              <NeonButton color={sound ? "gold" : "purple"} onClick={toggleSound}>Sound: {sound ? "On" : "Off"}</NeonButton>
            </div>
            {message && <p className="online-hint">{message}</p>}
          </>
        )}
      </NeonPanel>

      <NeonPanel className="settings-panel">
        <GlowText as="h2" color="blue" className="settings-panel__title">
          Game rules (set by the game server)
        </GlowText>
        {rules ? (
          <>
            <p className="online-hint">
              Rules v{rules.ruleVersion} · settings v{rules.configVersion} · {rules.engine === "TARGET_BALANCED_V1" ? "strategy game (results depend on bids, not random)" : "random draw"}
            </p>
            <div className="online-rules">{rules.body}</div>
          </>
        ) : (
          <p>Rules are shown once the game server is reachable.</p>
        )}
      </NeonPanel>
    </GamePageLayout>
  );
}

export default OnlineSettings;
