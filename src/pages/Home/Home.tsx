import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import GlowText from "../../components/GlowText";
import NeonButton from "../../components/NeonButton";
import GameCard from "../../components/GameCard";
import {
  SpinnerWheelIcon,
  HorseRacingIcon,
  LuckyCardIcon,
  LockedGameIcon,
} from "../../components/GameIcons";
import { useLicense, EXPIRY_WARNING_DAYS } from "../../app/LicenseContext";
import { getMachineIdInfo } from "../Login/licenseClient";
import { isOnlineMode } from "../../online/mode";

function Home() {
  const navigate = useNavigate();
  const { state, canAccessGame } = useLicense();
  const [machineIdDisplay, setMachineIdDisplay] = useState<string | null>(null);

  const spinnerLocked = !canAccessGame("SPINNER");
  const horseRacingLocked = !canAccessGame("HORSE_RACING");
  const luckyCardLocked = !canAccessGame("LUCKY_CARD");

  useEffect(() => {
    let cancelled = false;
    getMachineIdInfo().then((info) => {
      if (!cancelled) setMachineIdDisplay(info?.display ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="home">
      <div className="home__decor" aria-hidden="true">
        <svg className="home__decor-line home__decor-line--top" viewBox="0 0 200 60" fill="none">
          <path d="M0 40 L40 40 L55 10 L70 40 L200 40" stroke="var(--gold-1)" strokeWidth="2" />
        </svg>
        <svg className="home__decor-line home__decor-line--bottom" viewBox="0 0 200 60" fill="none">
          <path d="M0 20 L130 20 L145 50 L160 20 L200 20" stroke="var(--orange-accent)" strokeWidth="2" />
        </svg>
        <span className="spinner-spark spinner-spark--1" />
        <span className="spinner-spark spinner-spark--2" />
        <span className="spinner-spark spinner-spark--3" />
      </div>

      <header className="home__header">
        <div>
          <GlowText as="h1" color="blue" className="home__title">
            GAME ZONE
          </GlowText>
          <p className="home__subtitle">Choose Your Game</p>
        </div>

        {(machineIdDisplay || state.status === "valid") && (
          <div className="home__license-info">
            {machineIdDisplay && <span>Machine ID: {machineIdDisplay}</span>}
            {state.status === "valid" && (
              <>
                <span>Plan: {state.plan}</span>
                <span>Valid Until: {new Date(state.expiresAt).toLocaleDateString()}</span>
                <span>Games: {state.games.length}</span>
                {state.daysUntilExpiry <= EXPIRY_WARNING_DAYS && (
                  <span className="home__license-warning">
                    Expires in {Math.max(state.daysUntilExpiry, 0)} day{state.daysUntilExpiry === 1 ? "" : "s"}.
                  </span>
                )}
              </>
            )}
          </div>
        )}

        <div className="home__header-actions">
          {/* Online mode only (Sprint 9A): operator dashboard in an in-app window. */}
          {isOnlineMode() && window.api?.dashboard && (
            <NeonButton color="blue" className="home__action-btn" onClick={() => void window.api?.dashboard?.open()}>
              Operator Dashboard
            </NeonButton>
          )}
          <NeonButton color="gold" className="home__action-btn" onClick={() => navigate("/settings")}>
            Settings
          </NeonButton>
          <NeonButton color="pink" className="home__action-btn">
            Exit
          </NeonButton>
        </div>
      </header>

      <div className="home__grid">
        <GameCard
          title="SPINNER WHEEL"
          subtitle="Spin • Select • Win Points"
          color="blue"
          icon={<SpinnerWheelIcon />}
          disabled={spinnerLocked}
          badge={spinnerLocked ? "Locked" : undefined}
          onClick={() => navigate("/games/spinner")}
        />
        <GameCard
          title="HORSE RACING"
          subtitle="Race • Cheer • Win Points"
          color="purple"
          icon={<HorseRacingIcon />}
          disabled={horseRacingLocked}
          badge={horseRacingLocked ? "Locked" : undefined}
          onClick={() => navigate("/games/horse-racing")}
        />
        <GameCard
          title="LUCKY CARD"
          subtitle="Pick • Reveal • Win Points"
          color="pink"
          icon={<LuckyCardIcon />}
          disabled={luckyCardLocked}
          badge={luckyCardLocked ? "Locked" : undefined}
          onClick={() => navigate("/games/lucky-card")}
        />
        <GameCard
          title="COMING SOON"
          subtitle="New Game Arriving"
          color="orange"
          icon={<LockedGameIcon />}
          disabled
        />
      </div>
    </div>
  );
}

export default Home;
