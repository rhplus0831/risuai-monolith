import { parseSecretPath, type WRITE_ONLY_KINDS } from "../../../shared/llmSecrets.ts";
import { isSecretSet } from "./llmSecrets.svelte";

type AuxiliarySpec = typeof WRITE_ONLY_KINDS.secrets;
export type AuxSecretPath =
    | AuxiliarySpec["flat"][number]
    | {
          [Field in keyof AuxiliarySpec["nested"]]: `${Field}.${AuxiliarySpec["nested"][Field]}`;
      }[keyof AuxiliarySpec["nested"]];

/** The masked status with queued writes applied; no stored credential value enters the tab. */
export function auxSecretSet(path: AuxSecretPath): boolean {
    return isSecretSet(parseSecretPath(path.replace(".", "/"), "secrets")!, "secrets");
}
