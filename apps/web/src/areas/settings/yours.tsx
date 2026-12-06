import type { Prefs } from "@veltic/shared";
import { useRef, useState } from "react";
import { useDialog } from "../../lib/dialog.tsx";
import { Icon } from "../../lib/icons.tsx";
import { usePrefs } from "../../lib/prefs.ts";
import { usePrefsSaver } from "./data.ts";
import { useMe } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { Avatar } from "../../lib/ui.tsx";
import { Mini } from "./appearance.tsx";
import {
  CU_GOTO,
  CU_HOME,
  CU_KEYS,
  CU_SETUPS,
  CU_SIDE,
  cuApply,
  cuSummary,
  cuTrack,
  cuUndo,
  cuUndoNote,
  cuWhen,
  historyOf,
  layoutOf,
  setupChanges,
  setupLook,
} from "./customise.ts";
import { AP_OPEN } from "./look.ts";
import { Options, Segmented, StField, StRow, useStForm } from "./parts.tsx";
import { setStatus } from "./store.ts";
import type { DialogApiLike } from "./signal.ts";

/* Make it yours (mockups-mvp/customise.js): the hub with setups and recent changes, Layout,
   Shortcuts and Notifications. All of it is yours alone. Ask Veltic doesn't change settings
   yet, so the hub's "Describe it" box is left out. */
export const mod = () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl");
export const cmdK = () => (mod() === "⌘" ? "⌘K" : "Ctrl K");

function useHistoryActions() {
  const prefs = usePrefs();
  const save = usePrefsSaver();
  const notify = useNotify();
  const failed = () => notify("Your preferences changed elsewhere. Refresh and try again.", { tone: "warn" });
  const undo = (id: string) => {
    let kept: string[] | null = null;
    void save((current) => {
      const result = cuUndo(current, id);
      kept = result?.kept ?? null;
      return result ? pick(result.prefs) : null;
    })
      .then(() => notify(kept ? cuUndoNote(kept) : "Already undone."))
      .catch(failed);
  };
  return { prefs, save, notify, undo, failed };
}
/* The keys a customisation can touch, so a patch replaces exactly those. */
const pick = (p: Prefs): Prefs => ({
  appearance: p.appearance,
  layout: p.layout,
  notifications: p.notifications,
  commands: p.commands ?? [],
  history: p.history ?? [],
});

export function Hub() {
  const { prefs, save, notify, undo, failed } = useHistoryActions();
  const me = useMe().data;
  const person = me?.people.find((p) => p.id === me.userId);
  const history = historyOf(prefs).slice(0, 8);
  return (
    <form id="st-form" data-scope="personal" data-section="yours" onSubmit={(e) => e.preventDefault()}>
      <fieldset>
        <p className="st-intro">
          Make Veltic fit how you work. All of this is yours alone: teammates and organization owners never see or
          change it.
        </p>
        <div className="cu-section-head">
          <h3>Start from a setup</h3>
          <span>Each one is a starting point. Change any part later.</span>
        </div>
        <div className="cu-setups">
          {Object.entries(CU_SETUPS).map(([id, s]) => (
            <article key={id} className="cu-setup">
              <Mini look={setupLook(prefs, id)} />
              <div>
                <strong>{s.name}</strong>
                <p>{s.note}</p>
              </div>
              <button
                type="button"
                className="button small"
                aria-label={`Use the ${s.name} setup`}
                onClick={() => {
                  let entry: { id: string } | null = null;
                  void save((current) => {
                    const tracked = cuTrack(current, `${s.name} setup`, (p) => cuApply(p, setupChanges(id)));
                    entry = tracked.entry;
                    return tracked.entry ? pick(tracked.prefs) : null;
                  })
                    .then(() => {
                      const applied = entry as { id: string } | null;
                      if (!applied) return notify(`You already have the ${s.name} setup.`);
                      notify(`${s.name} setup applied for you.`, { undo: () => undo(applied.id) });
                    })
                    .catch(failed);
                }}
              >
                Use
              </button>
            </article>
          ))}
        </div>
        <div className="cu-section-head">
          <h3>Recent changes</h3>
          <span>Yours and Ask Veltic’s, newest first</span>
        </div>
        {history.length ? (
          <ol className="cu-history">
            {history.map((e) => (
              <li key={e.id} className={e.undone ? "is-undone" : ""}>
                <span className="cu-history-by" aria-hidden="true">
                  {e.by === "ask" ? <Icon name="sparkles" size={13} /> : <Avatar person={person} />}
                </span>
                <div>
                  <strong>{e.title}</strong>
                  <p>{cuSummary(e)}</p>
                  <span className="cu-history-meta">
                    {e.by === "ask" ? "Ask Veltic" : "You"} · {cuWhen(e.at)}
                    {e.undone ? " · Undone" : ""}
                  </span>
                </div>
                {!e.undone && (
                  <button type="button" className="button small ghost" onClick={() => undo(e.id)}>
                    <Icon name="refresh" size={12} />
                    Undo
                  </button>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p className="cu-empty">
            Changes you make here, in Settings, or through Ask Veltic show up here with an undo.
          </p>
        )}
      </fieldset>
    </form>
  );
}

function Toggle({
  name,
  label,
  help,
  checked,
  onChange,
}: {
  name: string;
  label: string;
  help?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="cu-toggle">
      <span>
        <strong>{label}</strong>
        {help && <small>{help}</small>}
      </span>
      <input type="checkbox" name={name} checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function LayoutSettings({ formKey, onSaved }: { formKey: string; onSaved: () => void }) {
  const { prefs, save, notify } = useHistoryActions();
  const loaded = layoutOf(prefs);
  const form = useStForm(formKey, loaded);
  const list = useRef<HTMLOListElement>(null);
  if (!form.values) return null;
  const v = form.values;
  const move = (id: string, dir: -1 | 1) => {
    const order = [...v.home];
    const i = order.indexOf(id);
    const j = i + dir;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j]!, order[i]!];
    form.update({ home: order }, "Save to keep the new order");
    requestAnimationFrame(() => {
      const row = list.current?.querySelector(`[data-home="${id}"]`);
      const own = row?.querySelector<HTMLButtonElement>(`[data-dir="${dir}"]`);
      (own && !own.disabled ? own : row?.querySelector<HTMLButtonElement>(`[data-dir="${-dir}"]`))?.focus();
    });
  };
  const submit = async () => {
    try {
      await save((current) => {
        const { prefs: next } = cuTrack(current, "Changed Layout", (p) => ({
          ...p,
          layout: {
            ...p.layout,
            open: v.open,
            sidebarPins: v.sidebarPins,
            home: v.home,
            hidden: v.hidden,
            side: v.side,
          },
        }));
        return { layout: next.layout, history: next.history } as Prefs;
      });
      form.saved(v);
      onSaved();
    } catch {
      notify("Your preferences changed elsewhere. Refresh and try again.", { tone: "warn" });
    }
  };
  const toggleHidden = (id: string, shown: boolean) =>
    form.update({ hidden: shown ? v.hidden.filter((x) => x !== id) : [...new Set([...v.hidden, id])] });
  const toggleSide = (id: string, shown: boolean) =>
    form.update({ side: shown ? v.side.filter((x) => x !== id) : [...new Set([...v.side, id])] });
  return (
    <form
      id="st-form"
      data-scope="personal"
      data-section="layout"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset>
        <p className="st-intro">Where things are, for you in this browser.</p>
        <StField label="Open Veltic to">
          <select name="open" value={v.open} onChange={(e) => form.update({ open: e.target.value })}>
            <Options options={AP_OPEN} />
          </select>
        </StField>
        <p className="st-help">
          Only when you open Veltic fresh, in a new tab or from a bookmark. Links to a project, agent or task always
          open where they point, and the Veltic mark always leads Home.
        </p>
        <fieldset className="cu-group">
          <legend>Home</legend>
          <p className="st-help">Show, hide and order the sections above Your projects.</p>
          <ol className="cu-order" ref={list}>
            {v.home.map((id, i) => {
              const name = CU_HOME[id as keyof typeof CU_HOME];
              return (
                <li key={id} data-home={id}>
                  {id === "needs" ? (
                    <span className="cu-order-check cu-order-always">
                      <Icon name="lock" size={12} />
                      <span>{name}</span>
                      <small>Shown whenever something needs you</small>
                    </span>
                  ) : (
                    <label className="cu-order-check">
                      <input
                        type="checkbox"
                        name="home"
                        value={id}
                        checked={!v.hidden.includes(id)}
                        onChange={(e) => toggleHidden(id, e.target.checked)}
                      />
                      <span>{name}</span>
                    </label>
                  )}
                  <span className="cu-order-moves">
                    <button
                      type="button"
                      className="icon-button"
                      data-dir="-1"
                      aria-label={`Move ${name} up`}
                      disabled={i === 0}
                      onClick={() => move(id, -1)}
                    >
                      <Icon name="arrowL" size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      data-dir="1"
                      aria-label={`Move ${name} down`}
                      disabled={i === v.home.length - 1}
                      onClick={() => move(id, 1)}
                    >
                      <Icon name="arrowR" size={13} />
                    </button>
                  </span>
                </li>
              );
            })}
            <li className="cu-order-fixed">
              <span>
                <Icon name="lock" size={12} />
                Your projects
              </span>
              <small>Always last</small>
            </li>
          </ol>
        </fieldset>
        <fieldset className="cu-group">
          <legend>Sidebar</legend>
          {Object.entries(CU_SIDE).map(([id, label]) => (
            <Toggle
              key={id}
              name={`side-${id}`}
              label={label}
              help={
                id === "repositories"
                  ? "Inside a project. Board and My agents always stay."
                  : "On Home and All my agents."
              }
              checked={!v.side.includes(id)}
              onChange={(on) => toggleSide(id, on)}
            />
          ))}
          <Toggle
            name="sidebarPins"
            label="Pinned projects"
            help="Your Today pins, on Home and All my agents."
            checked={v.sidebarPins}
            onChange={(on) => form.update({ sidebarPins: on })}
          />
          <p className="st-help">A hidden page is still one {cmdK()} away.</p>
        </fieldset>
        <p className="st-help">Workspace pane sizes stay saved separately for each agent.</p>
      </fieldset>
    </form>
  );
}

export function ShortcutsSettings({ formKey, onSaved }: { formKey: string; onSaved: () => void }) {
  const { prefs, save, notify, undo, failed } = useHistoryActions();
  const dialog = useDialog();
  const form = useStForm(formKey, { keys: layoutOf(prefs).keys });
  const [name, setName] = useState("");
  const [q, setQ] = useState("");
  if (!form.values) return null;
  const commands = prefs.commands ?? [];
  const submit = async () => {
    const keys = form.values!.keys;
    try {
      await save((current) => {
        const { prefs: next } = cuTrack(current, "Changed Shortcuts", (p) => ({ ...p, layout: { ...p.layout, keys } }));
        return { layout: next.layout, history: next.history } as Prefs;
      });
      form.saved({ keys });
      onSaved();
    } catch {
      notify("Your preferences changed elsewhere. Refresh and try again.", { tone: "warn" });
    }
  };
  const add = () => {
    if (!name.trim()) {
      document.getElementById("cu-command-name")?.focus();
      return notify("Give the command a name.", { tone: "warn" });
    }
    if (!q.trim()) {
      document.getElementById("cu-command-q")?.focus();
      return notify("Write what the command should ask.", { tone: "warn" });
    }
    const command = { id: crypto.randomUUID(), name: name.trim().slice(0, 40), q: q.trim().slice(0, 200) };
    let entry: { id: string } | null = null;
    void save((current) => {
      const tracked = cuTrack(
        current,
        `Command “${command.name}”`,
        (p) => ({ ...p, commands: [...(p.commands ?? []), command] }),
        [{ type: "command", id: command.id, name: command.name }],
      );
      entry = tracked.entry;
      return { commands: tracked.prefs.commands ?? [], history: tracked.prefs.history } as Prefs;
    })
      .then(() => {
        const added = entry as { id: string } | null;
        notify(`Command added to the top of ${cmdK()}.`, added ? { undo: () => undo(added.id) } : {});
      })
      .catch(failed);
    setName("");
    setQ("");
  };
  return (
    <form
      id="st-form"
      data-scope="personal"
      data-section="shortcuts"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset>
        <p className="st-intro">Keys and commands that work the way you do.</p>
        <Segmented
          name="keys"
          legend="Navigation keys"
          options={CU_KEYS}
          value={form.values.keys as keyof typeof CU_KEYS}
          onChange={(keys) => form.update({ keys })}
        />
        <p className="st-help">
          With G then a letter, press G and then H for Home, A for All my agents, B for the board, R for repositories or
          S for Make it yours. Press ? for every shortcut.
        </p>
        <StRow
          title="Keyboard shortcuts"
          description="Every shortcut in one place."
          action={
            <button
              type="button"
              className="button small"
              onClick={() => openShortcuts(dialog, form.values?.keys ?? "standard")}
            >
              View shortcuts
            </button>
          }
        />
        <fieldset className="cu-group">
          <legend>Your commands</legend>
          <p className="st-help">
            Saved questions at the top of {cmdK()}. They run in Ask Veltic, so they can read, or prepare actions that
            wait for your approval.
          </p>
          {commands.length > 0 && (
            <ul className="cu-commands">
              {commands.map((c) => (
                <li key={c.id}>
                  <span className="cu-command-icon" aria-hidden="true">
                    <Icon name="command" size={13} />
                  </span>
                  <div>
                    <strong>{c.name}</strong>
                    <p>{c.q}</p>
                  </div>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove ${c.name}`}
                    onClick={() => {
                      void save((current) => ({
                        commands: (current.commands ?? []).filter((x) => x.id !== c.id),
                      })).catch(failed);
                      notify(`Removed “${c.name}” from ${cmdK()}.`);
                    }}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="cu-command-add">
            <label className="field">
              <span>Name</span>
              <input
                id="cu-command-name"
                maxLength={40}
                placeholder="Morning check"
                autoComplete="off"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field">
              <span>What to ask</span>
              <input
                id="cu-command-q"
                maxLength={200}
                placeholder="What needs me, and what did my agents do overnight?"
                autoComplete="off"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </label>
            <button type="button" className="button" onClick={add}>
              <Icon name="plus" size={13} />
              Add command
            </button>
          </div>
        </fieldset>
      </fieldset>
    </form>
  );
}

// Morning brief and Notifications.
export { NotificationSettings } from "./notifications.tsx";

/* ---------- Keyboard shortcuts ---------- */
function Keys({ keys }: { keys: string[] }) {
  return (
    <>
      {keys.map((k, i) => (
        <kbd key={i}>{k}</kbd>
      ))}
    </>
  );
}
export function openShortcuts(dialog: DialogApiLike, navKeys: string) {
  const m = mod();
  const groups: Array<[string, Array<[string[], string]>]> = [
    [
      "Everywhere",
      [
        [[m, "K"], "Open the command palette"],
        [["Esc"], "Close a dialog, menu or picker"],
      ],
    ],
    ["Board", [[["/"], "Search the board"]]],
    [
      "Writing",
      [
        [["Enter"], "Send a message to an agent"],
        [["Shift", "Enter"], "Add a line"],
        [[m, "Enter"], "Create a project or start an agent"],
      ],
    ],
    [
      "Lists, menus and pickers",
      [
        [["↑", "↓"], "Move between items"],
        [["Enter"], "Choose"],
        [["Home", "End"], "First or last menu item"],
      ],
    ],
    [
      "Agent workspace",
      [
        [["←", "→"], "Resize a focused divider"],
        [["Home"], "Reset a focused divider"],
      ],
    ],
    [
      "Go to",
      navKeys === "goto"
        ? Object.entries(CU_GOTO).map(([key, label]): [string[], string] => [["G", key.toUpperCase()], label])
        : [[["G", "…"], "Turn on G then a letter in Shortcuts"]],
    ],
  ];
  dialog.open({
    title: "Keyboard shortcuts",
    body: (
      <div className="ap-keys">
        {groups.map(([title, rows]) => (
          <section key={title}>
            <h3>{title}</h3>
            <dl>
              {rows.map(([keys, what]) => (
                <div key={what}>
                  <dt>
                    <Keys keys={keys} />
                  </dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    ),
    footer: (
      <button className="button primary" onClick={dialog.close}>
        Done
      </button>
    ),
  });
}
export const resetStatus = () => setStatus("");
