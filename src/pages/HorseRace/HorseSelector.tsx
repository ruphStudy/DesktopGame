import { HORSES } from "./types";

interface HorseSelectorProps {
  selected: number | null;
  onSelect: (value: number) => void;
  disabled?: boolean;
}

function HorseSelector({ selected, onSelect, disabled = false }: HorseSelectorProps) {
  return (
    <div className="number-selector number-selector--horses">
      {HORSES.map((horse) => (
        <button
          key={horse}
          type="button"
          className={"number-selector__btn" + (selected === horse ? " number-selector__btn--active" : "")}
          onClick={() => onSelect(horse)}
          disabled={disabled}
        >
          {horse}
        </button>
      ))}
    </div>
  );
}

export default HorseSelector;
