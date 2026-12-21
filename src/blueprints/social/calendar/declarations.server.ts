import { readFileSync } from "node:fs"
import { isAbsolute } from "node:path"
import { parseMourningDeclarations } from "./editorial"

/** Fetch current operator-confirmed additions at each scheduling / dispatch
 * boundary. Missing or malformed configured records must halt dispatch. */
export function currentMourningDeclarations(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const file = env.UNDA_MOURNING_FILE?.trim()
  if (file && !isAbsolute(file)) throw Error("UNDA_MOURNING_FILE must be an absolute path")
  const fileNotices = file ? parseMourningDeclarations(JSON.parse(readFileSync(file, "utf8"))) : []
  const inline = env.UNDA_MOURNING_DECLARATIONS?.trim()
  const envNotices = inline ? parseMourningDeclarations(JSON.parse(inline)) : []
  return parseMourningDeclarations([...fileNotices, ...envNotices])
}
