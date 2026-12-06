import { useState } from "react";
import { Icon } from "../../lib/icons.tsx";
import { openAsk } from "./open.tsx";
import { useAskSuggestions } from "./panel.tsx";

/* The launcher's Ask box (mockups-mvp/ask.js askLauncher): a question opens Ask Veltic in the
   palette, and three or four suggestions come from what's going on now. */
export function AskBox() {
  const [question, setQuestion] = useState("");
  const suggestions = useAskSuggestions(null);
  const narrow = typeof matchMedia === "function" && matchMedia("(max-width: 760px)").matches;
  return (
    <>
      <form
        className="ask-box"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const q = question.trim();
          if (!q) return;
          setQuestion("");
          openAsk(q);
        }}
      >
        <span className="ask-box-mark" aria-hidden="true">
          <Icon name="sparkles" size={16} />
        </span>
        <input
          id="ask-box"
          name="q"
          autoComplete="off"
          enterKeyHint="send"
          aria-label="Ask Veltic"
          maxLength={400}
          placeholder={narrow ? "Ask about your work…" : "Ask about your projects, or say what to start…"}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button type="submit" className="ask-box-send" aria-label="Ask">
          <Icon name="arrowR" size={15} />
        </button>
      </form>
      <div className="ask-box-suggestions" role="group" aria-label="Suggested questions">
        {suggestions.map((q) => (
          <button key={q} type="button" className="ask-chip" onClick={() => openAsk(q)}>
            {q}
          </button>
        ))}
      </div>
    </>
  );
}
