import { LIMIT_OPTIONS } from "@veltic/shared";
import { useState } from "react";
import { money } from "./format.ts";

export function LimitInput({
  value,
  defaultValue = 10,
  onChange,
  name = "limit",
  label = "Spending limit",
  emptyLabel,
  max = 1000,
  options = LIMIT_OPTIONS,
}: {
  value?: string | number;
  defaultValue?: string | number;
  onChange?: (value: string) => void;
  name?: string;
  label?: string;
  emptyLabel?: string;
  max?: number;
  options?: number[];
}) {
  const [local, setLocal] = useState(String(defaultValue));
  const current = String(value ?? local);
  const [custom, setCustom] = useState(false);
  const [raw, setRaw] = useState(current);
  const change = (next: string) => {
    setLocal(next);
    onChange?.(next);
  };
  const offered = [...new Set([...options, ...(current && !custom ? [Number(current)] : [])])]
    .filter((n) => Number.isFinite(n) && n > 0 && n <= max)
    .sort((a, b) => a - b);
  return (
    <span className="limit-input">
      <select
        name={custom ? undefined : name}
        aria-label={label}
        value={custom ? "custom" : current}
        onChange={(e) => {
          const next = e.target.value;
          setCustom(next === "custom");
          if (next === "custom") setRaw(current);
          if (next !== "custom") change(next);
        }}
      >
        {emptyLabel && <option value="">{emptyLabel}</option>}
        {offered.map((n) => (
          <option key={n} value={n}>
            {money(n)}
          </option>
        ))}
        <option value="custom">Custom…</option>
      </select>
      {custom && (
        <input
          type="number"
          name={name}
          aria-label={`Custom ${label.toLowerCase()}`}
          value={raw}
          required
          min={0}
          max={max}
          step="any"
          autoFocus
          onChange={(e) => {
            e.target.setCustomValidity(Number(e.target.value) > 0 ? "" : "Enter an amount greater than $0.");
            setRaw(e.target.value);
            change(e.target.value);
          }}
        />
      )}
    </span>
  );
}
