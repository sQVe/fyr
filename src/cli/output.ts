export interface CliOutput {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
