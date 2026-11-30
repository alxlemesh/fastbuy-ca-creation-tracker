declare global {
  interface BigInt {
    toJSON(): string;
  }
}

export interface Logger {
  debug(...args: any[]): void;
  info(...args: any[]): void;
  warn(...args: any[]): void;
  error(...args: any[]): void;
  fatal(...args: any[]): void;
  child(bindings: Record<string, any>): Logger;
}
