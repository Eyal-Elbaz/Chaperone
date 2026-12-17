type ProcessLike = Pick<NodeJS.Process, "on">;

/**
 * Keeps the MCP server alive when an async path rejects somewhere unexpectedly.
 * Without a handler Node terminates the process, which an attacker could
 * trigger by racing a socket close against a pending operation.
 */
export function installProcessSafety(logger: (line: string) => void, proc: ProcessLike = process): void {
  proc.on("unhandledRejection", (reason: unknown) => {
    const detail = reason instanceof Error ? reason.stack ?? reason.message : String(reason);
    logger(`unhandled rejection: ${detail}`);
  });
}
