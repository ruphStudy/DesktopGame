import { CARDS } from "./types";

interface CardSelectorProps {
  selected: number | null;
  onSelect: (value: number) => void;
  disabled?: boolean;
}

function CardSelector({ selected, onSelect, disabled = false }: CardSelectorProps) {
  return (
    <div className="number-selector number-selector--cards">
      {CARDS.map((card) => (
        <button
          key={card}
          type="button"
          className={"number-selector__btn" + (selected === card ? " number-selector__btn--active" : "")}
          onClick={() => onSelect(card)}
          disabled={disabled}
        >
          {card}
        </button>
      ))}
    </div>
  );
}

export default CardSelector;
