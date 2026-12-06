import type { binaryFile } from "@veltic/shared";
type BinaryFile = NonNullable<ReturnType<typeof binaryFile>>;

export function BinaryFileView({ file, binary }: { file: string; binary: BinaryFile }) {
  return (
    <div className="binary-file">
      <p className="meta">
        Binary file, {binary.size < 1000 ? `${binary.size} B` : `${Math.round(binary.size / 1000)} KB`}
      </p>
      {binary.preview && <img src={binary.preview} alt={`Preview of ${file}`} />}
    </div>
  );
}
