interface NumberSelectorProps {
  selected: number | null;
  onSelect: (value: number) => void;
  disabled?: boolean;
}

function NumberSelector({ selected, onSelect, disabled = false }: NumberSelectorProps) {
  return (
    <div className="number-selector">
      {Array.from({ length: 10 }, (_, n) => n + 1).map((n) => (
        <button
          key={n}
          type="button"
          className={
            "number-selector__btn" + (selected === n ? " number-selector__btn--active" : "")
          }
          onClick={() => onSelect(n)}
          disabled={disabled}
        >
          {n}
        </button>
      ))}
    </div>
  );
}

export default NumberSelector;
