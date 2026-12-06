import { IDLE_LIMITS, IDLE_POLICIES } from "@veltic/shared";
import { useId, useState, type ReactNode } from "react";
import { money } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";

/* What happens to a workspace's compute when it's idle: a preset, a custom number of minutes
   or hours, or keep running, subject to managed capacity limits. The value is the policy:
   "keep", a number of minutes, or "" to inherit when an inherit label is given. */
const PRESETS = ["15", "30", "60", "120", "240", "480"];
type Unit = "minutes" | "hours";

const isCustom = (value: string) => value !== "" && value !== "keep" && !PRESETS.includes(value);
const toMinutes = (amount: string, unit: Unit) => Math.round(Number(amount) * (unit === "hours" ? 60 : 1));
const inRange = (minutes: number) => minutes >= IDLE_LIMITS.min && minutes <= IDLE_LIMITS.max;

/* The field with its label, laid out like the other form fields (a div, since it holds more
   than one control). */
export function IdleSetting({
  label = "When this workspace is idle",
  after,
  ...field
}: Parameters<typeof IdleField>[0] & { label?: ReactNode; after?: ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <span id={id}>{label}</span>
      <IdleField {...field} labelledBy={id} />
      {after}
    </div>
  );
}

export function IdleField({
  value,
  onChange,
  runningHourly,
  inherit,
  labelledBy,
}: {
  value: string;
  onChange: (value: string) => void;
  /* What an hour of this workspace's compute costs, for the continuous-running estimate. */
  runningHourly?: number | undefined;
  /* Offers "" (inherit) with this label. */
  inherit?: string | undefined;
  labelledBy?: string | undefined;
}) {
  const ids = useId();
  const [custom, setCustom] = useState(isCustom(value));
  const minutes = Number(value) || 60;
  const [unit, setUnit] = useState<Unit>(isCustom(value) && minutes % 60 === 0 ? "hours" : "minutes");
  const [amount, setAmount] = useState(String(unit === "hours" ? minutes / 60 : minutes));
  const customMinutes = toMinutes(amount, unit);
  const daily = runningHourly ? runningHourly * 24 : 0;
  const choose = (next: string) => {
    if (next === "custom") {
      setCustom(true);
      onChange(String(customMinutes));
      return;
    }
    setCustom(false);
    onChange(next);
  };
  const setCustomValue = (nextAmount: string, nextUnit: Unit) => {
    setAmount(nextAmount);
    setUnit(nextUnit);
    onChange(String(toMinutes(nextAmount, nextUnit)));
  };
  return (
    <div className="idle-field">
      <select
        {...(labelledBy ? { "aria-labelledby": labelledBy } : { "aria-label": "When this workspace is idle" })}
        value={custom ? "custom" : value}
        onChange={(e) => choose(e.target.value)}
      >
        {inherit !== undefined && <option value="">{inherit}</option>}
        {PRESETS.map((p) => (
          <option key={p} value={p}>
            {IDLE_POLICIES[p]}
          </option>
        ))}
        <option value="custom">Stop after a custom time</option>
        <option value="keep">{IDLE_POLICIES.keep}</option>
      </select>
      {custom && (
        <div className="idle-custom">
          <span aria-hidden="true">Stop after</span>
          <input
            aria-label="Idle time before stopping"
            type="number"
            inputMode="decimal"
            min={unit === "hours" ? 0.5 : IDLE_LIMITS.min}
            max={unit === "hours" ? IDLE_LIMITS.max / 60 : IDLE_LIMITS.max}
            step={unit === "hours" ? 0.5 : 1}
            value={amount}
            aria-invalid={!inRange(customMinutes)}
            aria-describedby={inRange(customMinutes) ? undefined : `${ids}-range`}
            onChange={(e) => setCustomValue(e.target.value, unit)}
          />
          <select
            aria-label="Unit"
            value={unit}
            onChange={(e) => {
              const next = e.target.value as Unit;
              setCustomValue(next === "hours" ? String(customMinutes / 60) : String(customMinutes), next);
            }}
          >
            <option value="minutes">minutes</option>
            <option value="hours">hours</option>
          </select>
          <span>idle</span>
        </div>
      )}
      {custom && !inRange(customMinutes) && (
        <p className="idle-error" id={`${ids}-range`}>
          Choose between {IDLE_LIMITS.min} minutes and 24 hours.
        </p>
      )}
      {value === "keep" && (
        <p className="idle-warning" role="note">
          <Icon name="alert" size={12} />
          <span>
            Managed capacity still follows your organization’s maximum idle time. Customer-controlled targets can stay
            on until you stop the workspace
            {daily > 0
              ? `. If it runs all day: about ${money(daily)} a day, ${money(daily * 30)} a month.`
              : ". Running compute may have provider costs."}
          </span>
        </p>
      )}
    </div>
  );
}
