declare module 'better-sqlite3' {
  namespace BetterSqlite3 {
    interface Statement {
      run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
      get(...params: unknown[]): unknown;
      all(...params: unknown[]): unknown[];
      iterate(...params: unknown[]): IterableIterator<unknown>;
    }

    interface Transaction<F extends (...args: any[]) => any> {
      (...args: Parameters<F>): ReturnType<F>;
    }

    interface Database {
      readonly open: boolean;
      pragma(source: string, options?: { simple?: boolean }): unknown;
      exec(source: string): this;
      prepare(source: string): Statement;
      transaction<F extends (...args: any[]) => any>(fn: F): Transaction<F>;
      backup(destinationFile: string): Promise<{ totalPages: number; remainingPages: number }>;
      close(): this;
    }
  }

  const BetterSqlite3: {
    new (filename: string, options?: Record<string, unknown>): BetterSqlite3.Database;
  };

  export = BetterSqlite3;
}
