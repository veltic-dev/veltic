export function PromptField({
  value,
  onChange,
  rows = 7,
}: {
  value: string;
  onChange: (value: string) => void;
  rows?: number;
}) {
  return (
    <label className="field">
      <span>What should it work on?</span>
      <textarea
        name="prompt"
        rows={rows}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Describe the work. You can add detail later."
        required
        maxLength={5000}
      />
    </label>
  );
}
