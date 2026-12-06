import { lintInstruction } from "@veltic/shared";
import { useAddSecret } from "./open.tsx";

export const looksLikeCredential = (text: string) => lintInstruction(text).some((issue) => issue.kind === "secret");

export function CredentialGuard({
  value,
  projectId,
  onMove,
  onSend,
}: {
  value: string;
  projectId: string;
  onMove: () => void;
  onSend: () => void;
}) {
  const addSecret = useAddSecret();
  return (
    <div className="secret-composer-guard" role="alert">
      <p>This looks like a key. Messages are kept in the transcript.</p>
      <button
        type="button"
        className="text-button"
        onClick={() => {
          onMove();
          addSecret({ projectId, initialValue: value });
        }}
      >
        Add as a secret
      </button>
      <button type="button" className="text-button" onClick={onSend}>
        Send anyway
      </button>
    </div>
  );
}
