import { useDialog } from "./dialog.tsx";

/* Stand-in for an entry point another area hasn't built yet. Areas replace their own. */
export function usePlaceholder() {
  const dialog = useDialog();
  return (title: string) =>
    dialog.open({
      title,
      body: <p className="muted">This part of the mockups isn't in the app yet.</p>,
      footer: (
        <button className="button" onClick={dialog.close}>
          Close
        </button>
      ),
    });
}
