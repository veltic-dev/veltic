export function QuickAnswers({
  options,
  onAnswer,
  disabled = false,
}: {
  options: string[];
  onAnswer: (answer: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="question-options" role="group" aria-label="Quick answers">
      {options.map((option) => (
        <button
          key={option}
          type="button"
          className="button small"
          disabled={disabled}
          onClick={() => onAnswer(option)}
        >
          {option}
        </button>
      ))}
    </div>
  );
}
