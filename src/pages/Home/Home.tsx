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

function Home() {
  const navigate = useNavigate();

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
        <div className="home__header-actions">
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
          onClick={() => navigate("/games/spinner")}
        />
        <GameCard
          title="HORSE RACING"
          subtitle="Race • Cheer • Win Points"
          color="purple"
          icon={<HorseRacingIcon />}
          onClick={() => navigate("/games/horse-racing")}
        />
        <GameCard
          title="LUCKY CARD"
          subtitle="Pick • Reveal • Win Points"
          color="pink"
          icon={<LuckyCardIcon />}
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
