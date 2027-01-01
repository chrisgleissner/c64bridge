import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";

/**
 * The lists of tools, prompts and resources have one page, so this server gives out no cursor. A cursor in a request comes from
 * another server or an earlier version, and the specification asks for an error: the first page would look like the next one.
 */
export function refuseCursor(params: { readonly cursor?: string | undefined } | undefined): void {
  if (params?.cursor) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid cursor: this list has one page. Repeat the request without a cursor.");
}
