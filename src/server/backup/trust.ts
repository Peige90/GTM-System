// Pinned trust anchors of the backups (G6 security S1, S3). PUBLIC keys only, nothing secret.
// Written by `pnpm setup:keychain --backup-key` from the keys it made in Keychain; commit and
// deploy this file. Until it is filled the cron writes no backup and every restore refuses.
//   BACKUP_ENCRYPTION_KEY_ID  key id of gtm-backup-public-key: the cron refuses to encrypt to any other key
//   BACKUP_SIGNERS            Ed25519 verify keys of the two writers: the cron (Vercel) and backup:now (Mac)
import type { TrustedSigner } from "./envelope";

export const BACKUP_ENCRYPTION_KEY_ID: string | null = "f18bd97e4eb960e6";

export const BACKUP_SIGNERS: readonly TrustedSigner[] = [
  { name: "cron", publicKey: "MCowBQYDK2VwAyEASqy2QEDaHQf+8fxJtmfXcDf5vA+QEDTInR8f7LIUp+U=" },
  { name: "mac", publicKey: "MCowBQYDK2VwAyEAbBViLLC3tfrLnS+TuX12EcQVNTcBDhpFNNruyY80GOg=" },
];
