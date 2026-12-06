import { useRef, useState, type ReactNode } from "react";
import { Icon } from "../../../lib/icons.tsx";
/* cleanup area */
import { NativeToolbar as Toolbar } from "./native-shared.tsx";

/* Native device UI concept (mockups-mvp/mobile.js): an interactive HTML screen labelled as a
   concept. It never compiles or runs Swift or Kotlin, and claims no native build. */
const ARTICLES = [
  {
    id: "one",
    title: "A little room to think",
    source: "Field Notes",
    minutes: 6,
    text: "The best ideas often arrive in the space between things. A quiet walk, an unhurried morning, a few pages saved for later.\n\nThis sample reading screen demonstrates navigation and typography. Its layout is rendered in HTML inside Veltic.",
  },
  {
    id: "two",
    title: "The shape of a good day",
    source: "Everyday",
    minutes: 4,
    text: "Small routines make a day feel like your own. Pick one thing to notice, one thing to finish, and one thing to leave for tomorrow.\n\nThis is sample content for the mobile preview concept.",
  },
  {
    id: "three",
    title: "Build fewer, better things",
    source: "Studio Journal",
    minutes: 8,
    text: "A thoughtful product makes room for the work. Start with one useful interaction, make it clear, then build outward.\n\nThis screen is a design concept, not the output of a native build.",
  },
];
export function NativePreview({
  targets,
  hasWeb,
  target,
  onTarget,
  toolbarContent,
}: {
  targets: string[];
  hasWeb: boolean;
  target: string | null;
  onTarget: (target: string) => void;
  toolbarContent?: ReactNode;
}) {
  const chosen = target && targets.includes(target) ? target : targets[0]!;
  const [article, setArticle] = useState<string | null>(null);
  const [tab, setTab] = useState<"library" | "saved">("library");
  const [saved, setSaved] = useState<string[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const open = ARTICLES.find((a) => a.id === article);
  const list = tab === "saved" ? ARTICLES.filter((a) => saved.includes(a.id)) : ARTICLES;
  return (
    <>
      <Toolbar
        toolbarContent={toolbarContent}
        targets={targets}
        hasWeb={hasWeb}
        target={chosen}
        onTarget={(t) => {
          setArticle(null);
          onTarget(t);
        }}
        onReset={() => {
          setArticle(null);
          setTab("library");
          setSaved([]);
        }}
      />
      <div className="native-stage">
        <section className={`device ${chosen}`} aria-label={`${chosen === "ios" ? "iOS" : "Android"} app concept`}>
          <div className="device-status">
            <span>9:41</span>
            <span className="device-camera" />
            <span>▰</span>
          </div>
          <div className="device-app">
            {open ? (
              <>
                <button className="device-back" onClick={() => setArticle(null)}>
                  ‹ Library
                </button>
                <div className="device-article">
                  <span>
                    {open.source} · {open.minutes} min
                  </span>
                  <h2 ref={heading} tabIndex={-1}>
                    {open.title}
                  </h2>
                  {open.text.split("\n\n").map((p) => (
                    <p key={p}>{p}</p>
                  ))}
                  <button
                    className="device-save"
                    onClick={() => setSaved((s) => (s.includes(open.id) ? s : [...s, open.id]))}
                  >
                    {saved.includes(open.id) ? "Saved to your list" : "Save for later"}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="device-intro">
                  <span>Kava</span>
                  <h2>{tab === "saved" ? "Saved for later" : "Your library"}</h2>
                  <p>A little space for a good read.</p>
                </div>
                <div className="device-articles">
                  {list.length ? (
                    list.map((a) => {
                      const i = ARTICLES.indexOf(a);
                      return (
                        <button
                          key={a.id}
                          className="device-article-row"
                          onClick={() => {
                            setArticle(a.id);
                            requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
                          }}
                        >
                          <span className={`book-cover cover-${i}`} aria-hidden="true">
                            {["a", "d", "b"][i]}
                          </span>
                          <span>
                            <strong>{a.title}</strong>
                            <small>
                              {a.source} · {a.minutes} min
                            </small>
                          </span>
                          <span>›</span>
                        </button>
                      );
                    })
                  ) : (
                    <p className="device-empty">Open an article and save it for later.</p>
                  )}
                </div>
              </>
            )}
          </div>
          <nav className="device-nav" aria-label="Sample app navigation">
            <button
              aria-pressed={tab !== "saved"}
              onClick={() => {
                setTab("library");
                setArticle(null);
              }}
            >
              <Icon name="book" size={16} />
              Library
            </button>
            <button
              aria-pressed={tab === "saved"}
              onClick={() => {
                setTab("saved");
                setArticle(null);
              }}
            >
              <Icon name="bookmark" size={16} />
              Saved{saved.length ? ` · ${saved.length}` : ""}
            </button>
          </nav>
          <div className="device-home" />
        </section>
      </div>
      <div className="native-disclaimer">
        <Icon name="info" size={13} />
        <span>UI concept only. Swift / Kotlin execution and device streaming are not connected.</span>
      </div>
    </>
  );
}
NativePreview.Toolbar = Toolbar;
