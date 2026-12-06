// src/components/FormControls.tsx — TypeScript React / Tauri WebView2 / Windows

export function ToggleSwitch({
  checked,
  label,
  hint,
  onChange,
  disabled = false,
}: {
  checked: boolean;
  label: string;
  hint?: string;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className={`switch-row ${checked ? 'is-checked' : ''} ${disabled ? 'is-disabled' : ''}`}>
      <input
        type="checkbox"
        role="switch"
        className="switch-native"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="switch-copy">
        <span className="switch-label">{label}</span>
        {hint && <span className="switch-hint">{hint}</span>}
      </span>
      <span className="switch-track" aria-hidden="true">
        <span className="switch-thumb" />
      </span>
    </label>
  );
}

export function SegmentedControl<T extends string>({
  label,
  ariaLabel,
  value,
  options,
  onChange,
}: {
  label?: string;
  ariaLabel?: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (next: T) => void;
}) {
  return (
    <div className="segmented-field">
      {label && <span className="segmented-label">{label}</span>}
      <div className="segmented-control" role="radiogroup" aria-label={ariaLabel || label}>
        {options.map((opt) => {
          const active = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              className={`segmented-option ${active ? 'is-active' : ''}`}
              onClick={() => onChange(opt.value)}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
