export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}
