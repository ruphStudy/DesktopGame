import { useEffect, useState } from "react";
import GamePageLayout from "../../components/GamePageLayout";
import GlowText from "../../components/GlowText";
import NeonButton from "../../components/NeonButton";
import NeonPanel from "../../components/NeonPanel";
import {
  DEFAULT_GAME_CONFIG,
  loadGameConfig,
  saveGameConfig,
  validateGameConfig,
} from "../../game-engine/config/gameConfig";
import type { GameConfigValidationErrors } from "../../game-engine/config/gameConfig";

const SPINNER_CONFIG_PREFIX = "spinner";

function Settings() {
  const [roundDurationMinutes, setRoundDurationMinutes] = useState(
    String(DEFAULT_GAME_CONFIG.roundDurationSeconds / 60),
  );
  const [winMultiplierInput, setWinMultiplierInput] = useState(String(DEFAULT_GAME_CONFIG.winMultiplier));
  const [soundEnabled, setSoundEnabled] = useState(DEFAULT_GAME_CONFIG.soundEnabled);
  const [autoSpinEnabled, setAutoSpinEnabled] = useState(DEFAULT_GAME_CONFIG.autoSpinEnabled);
  const [errors, setErrors] = useState<GameConfigValidationErrors>({});
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadGameConfig(SPINNER_CONFIG_PREFIX).then((config) => {
      if (cancelled) return;
      setRoundDurationMinutes(String(config.roundDurationSeconds / 60));
      setWinMultiplierInput(String(config.winMultiplier));
      setSoundEnabled(config.soundEnabled);
      setAutoSpinEnabled(config.autoSpinEnabled);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  function handleSave() {
    const roundDurationSeconds = Math.round(Number(roundDurationMinutes) * 60);
    const winMultiplier = Number(winMultiplierInput);

    const nextErrors = validateGameConfig({ roundDurationSeconds, winMultiplier });
    setErrors(nextErrors);
    setStatusMessage(null);

    if (Object.keys(nextErrors).length > 0) return;

    void saveGameConfig(SPINNER_CONFIG_PREFIX, {
      roundDurationSeconds,
      winMultiplier,
      soundEnabled,
      autoSpinEnabled,
    }).then(() => {
      setStatusMessage("Settings saved.");
    });
  }

  function handleResetDefaults() {
    setRoundDurationMinutes(String(DEFAULT_GAME_CONFIG.roundDurationSeconds / 60));
    setWinMultiplierInput(String(DEFAULT_GAME_CONFIG.winMultiplier));
    setSoundEnabled(DEFAULT_GAME_CONFIG.soundEnabled);
    setAutoSpinEnabled(DEFAULT_GAME_CONFIG.autoSpinEnabled);
    setErrors({});
    void saveGameConfig(SPINNER_CONFIG_PREFIX, DEFAULT_GAME_CONFIG).then(() => {
      setStatusMessage("Reset to defaults.");
    });
  }

  return (
    <GamePageLayout title="Settings" color="gold">
      <NeonPanel className="settings-panel">
        <GlowText as="h2" color="blue" className="settings-panel__title">
          Spinner Wheel Settings
        </GlowText>

        <div className="entry-controls__field">
          <label className="field-label">Round Duration (minutes)</label>
          <input
            type="number"
            className="input input--full"
            min={1}
            max={60}
            value={roundDurationMinutes}
            onChange={(e) => {
              setRoundDurationMinutes(e.target.value);
              setStatusMessage(null);
            }}
          />
          {errors.roundDurationSeconds && <p className="field-error">{errors.roundDurationSeconds}</p>}
        </div>

        <div className="entry-controls__field">
          <label className="field-label">Win Multiplier</label>
          <input
            type="number"
            className="input input--full"
            min={1}
            max={100}
            value={winMultiplierInput}
            onChange={(e) => {
              setWinMultiplierInput(e.target.value);
              setStatusMessage(null);
            }}
          />
          {errors.winMultiplier && <p className="field-error">{errors.winMultiplier}</p>}
        </div>

        <div className="settings-panel__toggle-row">
          <span className="field-label">Sound</span>
          <NeonButton
            color={soundEnabled ? "gold" : "purple"}
            className="home__action-btn"
            onClick={() => {
              setSoundEnabled((prev) => !prev);
              setStatusMessage(null);
            }}
          >
            {soundEnabled ? "On" : "Off"}
          </NeonButton>
        </div>

        <div className="settings-panel__toggle-row">
          <span className="field-label">Auto Spin</span>
          <NeonButton
            color={autoSpinEnabled ? "gold" : "purple"}
            className="home__action-btn"
            onClick={() => {
              setAutoSpinEnabled((prev) => !prev);
              setStatusMessage(null);
            }}
          >
            {autoSpinEnabled ? "On" : "Off"}
          </NeonButton>
        </div>

        {statusMessage && <p className="settings-panel__status">{statusMessage}</p>}

        <div className="settings-panel__actions">
          <NeonButton color="blue" onClick={handleSave}>
            Save Settings
          </NeonButton>
          <NeonButton color="pink" onClick={handleResetDefaults}>
            Reset Defaults
          </NeonButton>
        </div>
      </NeonPanel>
    </GamePageLayout>
  );
}

export default Settings;
