import { useEffect, useRef, useState } from "react";
import { Icon } from "../../lib/icons.tsx";
import { AskFooter, AskScope, AskThread, useAsk } from "../ask/panel.tsx";
import { AskPhoneContext } from "../ask/presentation.ts";
import { AskField } from "./home.tsx";
import { usePhoneSearch } from "./shell.tsx";
import { Sheet } from "./ui.tsx";

export function AskOrStart({ close }: { close: () => void }) {
  const { update } = usePhoneSearch();
  return (
    <Sheet title="Ask or start" close={close}>
      <AskField />
      <button className="cp-start-row" onClick={() => update({ compose: undefined, start: 1 }, true)}>
        <span className="cp-start-mark">
          <Icon name="sparkles" />
        </span>
        <span>
          <strong>Start an agent</strong>
          <small>Describe the work, choose a model and set a limit.</small>
        </span>
        <Icon name="chevronR" size={16} />
      </button>
    </Sheet>
  );
}
export function AskSheet({ close }: { close: () => void }) {
  return (
    <AskPhoneContext.Provider value={true}>
      <PhoneAsk close={close} />
    </AskPhoneContext.Provider>
  );
}
function PhoneAsk({ close }: { close: () => void }) {
  const { search } = usePhoneSearch();
  const state = useAsk(search.project ?? null, () => close());
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const started = useRef(false);
  const ask = useRef(state.ask);
  const stop = useRef(state.stop);
  useEffect(() => {
    ask.current = state.ask;
    stop.current = state.stop;
  }, [state.ask, state.stop]);
  useEffect(() => () => stop.current(), []);
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled && !started.current && search.q) {
        started.current = true;
        void ask.current(search.q);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [search.q]);
  return (
    <Sheet title="Ask Veltic" full close={close}>
      <div className="cp-ask-panel">
        <AskScope state={state} projectId={search.project ?? null} />
        <AskThread state={state} onClose={close} onFocusInput={() => input.current?.focus()} />
        <form
          className="cp-ask-field"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim() && !state.busy) {
              void state.ask(text);
              setText("");
            }
          }}
        >
          <input
            ref={input}
            data-autofocus
            aria-label="Ask Veltic a question"
            placeholder="Ask about your work…"
            value={text}
            maxLength={400}
            onChange={(event) => setText(event.target.value)}
          />
          <button className="icon-button" aria-label="Send question" disabled={!text.trim() || state.busy}>
            <Icon name="send" />
          </button>
        </form>
        <AskFooter state={state} onFocusInput={() => input.current?.focus()} />
      </div>
    </Sheet>
  );
}
