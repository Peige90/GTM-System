"use client";

// Step 1 of the import wizard: the file goes to the upload route (admin,
// ≤ 4 MB, ≤ 5,000 rows (app export: 10,000 Accounts + Prospects rows), same-origin POST with a Content-Length), which stages
// it and answers with the batch id; the wizard continues on /import/<batch>.
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Icon } from "../ui/icons";
import { Card } from "../ui/primitives";
import { Button, ErrorText, type WriteError } from "../write/kit";

const UPLOAD_ERROR: Record<string, string> = {
  IMPORT_TOO_LARGE: "The file is larger than 4 MB.",
  IMPORT_TOO_MANY_ROWS: "Too many rows: a research file takes up to 5,000, a file exported from this app up to 10,000 account and prospect rows. Split it and import the parts.",
  IMPORT_NO_HEADER: "No header row with a company column was found.",
  IMPORT_UNREADABLE: "The file could not be read. Use .xlsx or .csv.",
  IMPORT_TOO_MANY_STAGED: "You have 5 imports waiting. Commit them, or wait 24 hours for them to expire.",
  PII_GATE: "Imports open on production after the data migration has run.",
  ORIGIN: "The upload must come from this app.",
  LENGTH_REQUIRED: "The upload had no size. Try again.",
  VALIDATION: "Choose a file first.",
};

export function UploadCard() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<WriteError | null>(null);
  const upload = async () => {
    if (!file) return;
    setPending(true);
    setError(null);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch("/api/import/upload", { method: "POST", body });
      const data = (await res.json().catch(() => null)) as { batchId?: string; code?: string } | null;
      if (res.status === 201 && data?.batchId) return router.push(`/import/${data.batchId}`);
      const code = data?.code ?? (res.status === 401 ? "UNAUTHENTICATED" : res.status === 403 ? "FORBIDDEN" : "");
      setError({ message: UPLOAD_ERROR[code] ?? (res.status === 401 ? "Your session ended. Sign in again." : "The upload failed. Try again."), code });
    } catch {
      setError({ message: "The upload failed. Try again." });
    } finally {
      setPending(false);
    }
  };
  return (
    <Card className="p-6" data-testid="import-upload">
      <div className="flex flex-wrap items-center gap-4">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-mint text-leaf">
          <Icon name="import" size={22} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-forest">Research file (.xlsx or .csv)</p>
          <p className="text-2xs text-cool-gray">Up to 4 MB and 5,000 rows (a file exported from this app: 10,000 account and prospect rows). Columns are matched to fields by name; you check the mapping and the preview before anything is written.</p>
        </div>
        <input ref={input} type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" data-testid="import-file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <Button onClick={() => input.current?.click()}>{file ? file.name : "Choose a file"}</Button>
        <Button tone="primary" onClick={upload} disabled={!file || pending} data-testid="import-upload-button">
          {pending ? "Reading the file…" : "Upload and map columns"}
        </Button>
      </div>
      <div className="mt-3">
        <ErrorText error={error} />
      </div>
    </Card>
  );
}
