/**
 * Faithful in-memory IndexedDB fake for Vitest (`node` environment).
 *
 * Supports `ClipInsightsDB` schema upgrades, auto-increment and composite
 * primary keys, sparse & unique indexes, `IDBKeyRange` bounds, `openKeyCursor`,
 * serialized transaction locking on overlapping scopes, transaction commit/abort
 * rollback with `AbortError` request rejection, structured cloning, and
 * simulating closing and reopening storage across persistent backing maps.
 *
 * Known limitation: transaction auto-commit uses a pure-microtask idle check
 * (so tests using `vi.useFakeTimers()` never stall on timers). Because
 * `fakeChrome` also settles on microtasks, production code that mistakenly
 * awaits `chrome.storage` or other async APIs inside `withClipStore` would not
 * trigger `TransactionInactiveError` here even though real Chrome IndexedDB
 * commits at the end of the microtask turn.
 */

type KeyPrimitive = number | string | Date;
type KeyLike = KeyPrimitive | KeyLike[];

interface IndexSpec {
  name: string;
  keyPath: string | string[];
  unique: boolean;
}

interface StoreSchema {
  name: string;
  keyPath: string | string[];
  autoIncrement: boolean;
  indexes: Map<string, IndexSpec>;
}

interface PersistentStore {
  schema: StoreSchema;
  records: Map<string, { key: KeyLike; value: unknown }>;
  nextKey: number;
}

interface PersistentDatabase {
  name: string;
  version: number;
  stores: Map<string, PersistentStore>;
  txQueue: FakeTransaction[];
}

function keyTypeRank(key: KeyLike): number {
  if (typeof key === 'number') return 0;
  if (key instanceof Date) return 1;
  if (typeof key === 'string') return 2;
  if (Array.isArray(key)) return 4;
  throw new TypeError(`Unsupported IDB key: ${String(key)}`);
}

export function compareIdbKeys(a: KeyLike, b: KeyLike): number {
  const rankA = keyTypeRank(a);
  const rankB = keyTypeRank(b);
  if (rankA !== rankB) return rankA < rankB ? -1 : 1;

  if (typeof a === 'number' && typeof b === 'number') {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }
  if (a instanceof Date && b instanceof Date) {
    const ta = a.getTime();
    const tb = b.getTime();
    return ta === tb ? 0 : ta < tb ? -1 : 1;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return a === b ? 0 : a < b ? -1 : 1;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i += 1) {
      const cmp = compareIdbKeys(a[i], b[i]);
      if (cmp !== 0) return cmp;
    }
    return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
  }
  return 0;
}

function encodeKey(key: KeyLike): string {
  if (typeof key === 'number') {
    if (Number.isNaN(key)) throw new DOMException('Invalid NaN key', 'DataError');
    return `n:${Object.is(key, -0) ? '0' : String(key)}`;
  }
  if (key instanceof Date) return `d:${String(key.getTime())}`;
  if (typeof key === 'string') return `s:${JSON.stringify(key)}`;
  if (Array.isArray(key)) return `a:[${key.map(encodeKey).join(',')}]`;
  throw new DOMException('Invalid IDB key', 'DataError');
}

function isValidKey(value: unknown): value is KeyLike {
  if (typeof value === 'number') return !Number.isNaN(value);
  if (typeof value === 'string') return true;
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  if (Array.isArray(value)) return value.every(isValidKey);
  return false;
}

function readPathSegment(obj: unknown, segment: string): unknown {
  if (typeof obj !== 'object' || obj === null) return undefined;
  let current: unknown = obj;
  for (const part of segment.split('.')) {
    if (typeof current !== 'object' || current === null || !(part in current)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function extractKeyPath(value: unknown, keyPath: string | string[]): KeyLike | undefined {
  if (Array.isArray(keyPath)) {
    const parts: KeyLike[] = [];
    for (const seg of keyPath) {
      const val = readPathSegment(value, seg);
      if (!isValidKey(val)) return undefined;
      parts.push(val);
    }
    return parts;
  }
  const val = readPathSegment(value, keyPath);
  return isValidKey(val) ? val : undefined;
}

function assignKeyPath(target: unknown, keyPath: string | string[], key: KeyLike): void {
  if (Array.isArray(keyPath)) return;
  if (typeof target !== 'object' || target === null) return;
  (target as Record<string, unknown>)[keyPath] = key;
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

export class FakeIDBKeyRange {
  readonly lower: KeyLike | undefined;
  readonly upper: KeyLike | undefined;
  readonly lowerOpen: boolean;
  readonly upperOpen: boolean;

  constructor(lower: KeyLike | undefined, upper: KeyLike | undefined, lowerOpen: boolean, upperOpen: boolean) {
    this.lower = lower;
    this.upper = upper;
    this.lowerOpen = lowerOpen;
    this.upperOpen = upperOpen;
  }

  includes(key: unknown): boolean {
    if (!isValidKey(key)) return false;
    if (this.lower !== undefined) {
      const cmp = compareIdbKeys(key, this.lower);
      if (cmp < 0 || (cmp === 0 && this.lowerOpen)) return false;
    }
    if (this.upper !== undefined) {
      const cmp = compareIdbKeys(key, this.upper);
      if (cmp > 0 || (cmp === 0 && this.upperOpen)) return false;
    }
    return true;
  }

  static only(value: KeyLike): FakeIDBKeyRange {
    return new FakeIDBKeyRange(value, value, false, false);
  }

  static bound(lower: KeyLike, upper: KeyLike, lowerOpen = false, upperOpen = false): FakeIDBKeyRange {
    return new FakeIDBKeyRange(lower, upper, lowerOpen, upperOpen);
  }

  static lowerBound(lower: KeyLike, open = false): FakeIDBKeyRange {
    return new FakeIDBKeyRange(lower, undefined, open, true);
  }

  static upperBound(upper: KeyLike, open = false): FakeIDBKeyRange {
    return new FakeIDBKeyRange(undefined, upper, true, open);
  }
}

function matchesQuery(key: KeyLike, query?: unknown): boolean {
  if (query === undefined || query === null) return true;
  if (query instanceof FakeIDBKeyRange) return query.includes(key);
  if (isValidKey(query)) return compareIdbKeys(key, query) === 0;
  return false;
}

interface FakeRequest<T> {
  result: T;
  error: DOMException | null;
  onsuccess: ((ev: Event) => void) | null;
  onerror: ((ev: Event) => void) | null;
}

function makeRequest<T>(): FakeRequest<T> {
  return {
    result: undefined as T,
    error: null,
    onsuccess: null,
    onerror: null,
  };
}

interface StagedStore {
  schema: StoreSchema;
  records: Map<string, { key: KeyLike; value: unknown }>;
  nextKey: number;
}

interface IndexEntry {
  indexKey: KeyLike;
  primaryKey: KeyLike;
  value: unknown;
}

function transactionsConflict(a: FakeTransaction, b: FakeTransaction): boolean {
  if (a.mode === 'readonly' && b.mode === 'readonly') return false;
  for (const name of a.storeNames) {
    if (b.storeNames.has(name)) return true;
  }
  return false;
}

class FakeTransaction {
  readonly mode: IDBTransactionMode;
  readonly storeNames: Set<string>;
  error: DOMException | null = null;
  oncomplete: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onabort: ((ev: Event) => void) | null = null;

  private readonly persistentDb: PersistentDatabase;
  private readonly staged = new Map<string, StagedStore>();
  private readonly pendingRequests = new Set<FakeRequest<unknown>>();
  private readonly queuedWork: Array<() => void> = [];
  private state: 'queued' | 'active' | 'committed' | 'aborted' = 'queued';
  private pendingOps = 0;
  private activitySeq = 0;
  private settleScheduled = false;

  constructor(persistentDb: PersistentDatabase, storeNames: string[], mode: IDBTransactionMode) {
    this.persistentDb = persistentDb;
    this.mode = mode;
    for (const name of storeNames) {
      if (!persistentDb.stores.has(name)) {
        throw new DOMException(`Object store "${name}" not found`, 'NotFoundError');
      }
    }
    this.storeNames = new Set(storeNames);
    this.persistentDb.txQueue.push(this);
    this.tryActivate();
  }

  isQueued(): boolean {
    return this.state === 'queued';
  }

  tryActivate(): void {
    if (this.state !== 'queued') return;
    for (const other of this.persistentDb.txQueue) {
      if (other === this) break;
      if (transactionsConflict(other, this)) return;
    }
    this.state = 'active';
    for (const name of this.storeNames) {
      const store = this.persistentDb.stores.get(name);
      if (!store) continue;
      const copy = new Map<string, { key: KeyLike; value: unknown }>();
      for (const [k, entry] of store.records) {
        copy.set(k, { key: cloneValue(entry.key), value: cloneValue(entry.value) });
      }
      this.staged.set(name, { schema: store.schema, records: copy, nextKey: store.nextKey });
    }
    const work = this.queuedWork.splice(0);
    for (const fn of work) fn();
    this.scheduleIdleCommitCheck();
  }

  objectStore(name: string): IDBObjectStore {
    if (!this.storeNames.has(name)) {
      throw new DOMException(`Object store "${name}" not in transaction scope`, 'NotFoundError');
    }
    return this.createStoreProxy(name);
  }

  abort(cause?: DOMException): void {
    if (this.state !== 'active' && this.state !== 'queued') return;
    this.state = 'aborted';
    this.queuedWork.length = 0;
    this.releaseFromQueue();
    const unsettled = Array.from(this.pendingRequests);
    this.pendingRequests.clear();
    const abortErr = cause ?? this.error ?? new DOMException('Transaction aborted', 'AbortError');
    queueMicrotask(() => {
      for (const req of unsettled) {
        req.error = abortErr;
        req.onerror?.({} as Event);
      }
      this.onabort?.({} as Event);
    });
  }

  private getStaged(name: string): StagedStore {
    const store = this.staged.get(name);
    if (!store) throw new DOMException(`Object store "${name}" not in transaction scope`, 'NotFoundError');
    return store;
  }

  private releaseFromQueue(): void {
    const idx = this.persistentDb.txQueue.indexOf(this);
    if (idx !== -1) this.persistentDb.txQueue.splice(idx, 1);
    for (const tx of Array.from(this.persistentDb.txQueue)) {
      if (tx.isQueued()) tx.tryActivate();
    }
  }

  private assertActive(): void {
    if (this.state !== 'active' && this.state !== 'queued') {
      throw new DOMException('Transaction is no longer active', 'TransactionInactiveError');
    }
  }

  private assertWritable(): void {
    this.assertActive();
    if (this.mode === 'readonly') {
      throw new DOMException('Cannot write in a readonly transaction', 'ReadOnlyError');
    }
  }

  private bumpActivity(): void {
    this.activitySeq += 1;
    this.scheduleIdleCommitCheck();
  }

  private scheduleIdleCommitCheck(): void {
    if (this.settleScheduled || this.state !== 'active') return;
    this.settleScheduled = true;
    // Drain pure microtasks (zero timers/sleeps) so async `withClipStore`
    // callbacks resuming after `promisifyRequest` can issue follow-up requests
    // before the transaction auto-commits.
    const check = (remainingTicks: number, observedSeq: number) => {
      queueMicrotask(() => {
        if (this.state !== 'active') {
          this.settleScheduled = false;
          return;
        }
        if (this.pendingOps > 0) {
          this.settleScheduled = false;
          return;
        }
        if (this.activitySeq !== observedSeq) {
          check(8, this.activitySeq);
          return;
        }
        if (remainingTicks > 0) {
          check(remainingTicks - 1, observedSeq);
          return;
        }
        this.settleScheduled = false;
        this.commit();
      });
    };
    check(8, this.activitySeq);
  }

  private commit(): void {
    if (this.state !== 'active') return;
    this.state = 'committed';
    if (this.mode === 'readwrite') {
      for (const [name, stagedStore] of this.staged) {
        const target = this.persistentDb.stores.get(name);
        if (!target) continue;
        target.records = stagedStore.records;
        target.nextKey = stagedStore.nextKey;
      }
    }
    this.releaseFromQueue();
    this.oncomplete?.({} as Event);
  }

  private runOp<T>(work: () => T): IDBRequest<T> {
    this.assertActive();
    const request = makeRequest<T>();
    this.pendingRequests.add(request as FakeRequest<unknown>);
    this.pendingOps += 1;
    this.bumpActivity();
    const execute = () => {
      queueMicrotask(() => {
        if (this.state !== 'active') return;
        try {
          request.result = work();
          this.pendingRequests.delete(request as FakeRequest<unknown>);
          this.pendingOps -= 1;
          this.bumpActivity();
          request.onsuccess?.({} as Event);
        } catch (err) {
          this.pendingRequests.delete(request as FakeRequest<unknown>);
          this.pendingOps -= 1;
          const domErr = err instanceof DOMException ? err : new DOMException(String(err), 'AbortError');
          request.error = domErr;
          this.error = domErr;
          request.onerror?.({} as Event);
          this.onerror?.({} as Event);
          this.abort(domErr);
        }
      });
    };
    if (this.state === 'active') {
      execute();
    } else {
      this.queuedWork.push(execute);
    }
    return request as unknown as IDBRequest<T>;
  }

  private writeRecord(store: StagedStore, rawValue: unknown, overwrite: boolean): KeyLike {
    const value = cloneValue(rawValue);
    let primaryKey = extractKeyPath(value, store.schema.keyPath);
    if (primaryKey === undefined) {
      if (!store.schema.autoIncrement) {
        throw new DOMException('Record missing required keyPath', 'DataError');
      }
      primaryKey = store.nextKey;
      store.nextKey += 1;
      assignKeyPath(value, store.schema.keyPath, primaryKey);
    } else if (store.schema.autoIncrement && typeof primaryKey === 'number' && primaryKey >= store.nextKey) {
      store.nextKey = Math.floor(primaryKey) + 1;
    }

    const encodedPrimary = encodeKey(primaryKey);
    if (!overwrite && store.records.has(encodedPrimary)) {
      throw new DOMException(`Key already exists in store "${store.schema.name}"`, 'ConstraintError');
    }

    // Validate unique indexes against all other rows in this store.
    for (const index of store.schema.indexes.values()) {
      if (!index.unique) continue;
      const candidateKey = extractKeyPath(value, index.keyPath);
      if (candidateKey === undefined) continue;
      const encodedCandidate = encodeKey(candidateKey);
      for (const [otherPrimary, entry] of store.records) {
        if (otherPrimary === encodedPrimary) continue;
        const existingIndexKey = extractKeyPath(entry.value, index.keyPath);
        if (existingIndexKey !== undefined && encodeKey(existingIndexKey) === encodedCandidate) {
          throw new DOMException(
            `Unique constraint failed on index "${index.name}" in store "${store.schema.name}"`,
            'ConstraintError',
          );
        }
      }
    }

    store.records.set(encodedPrimary, { key: primaryKey, value });
    return cloneValue(primaryKey);
  }

  private indexEntries(store: StagedStore, spec: IndexSpec, query?: unknown): IndexEntry[] {
    const entries: IndexEntry[] = [];
    for (const { key: primaryKey, value } of store.records.values()) {
      const indexKey = extractKeyPath(value, spec.keyPath);
      if (indexKey === undefined) continue;
      if (!matchesQuery(indexKey, query)) continue;
      entries.push({ indexKey, primaryKey, value });
    }
    entries.sort((a, b) => {
      const cmp = compareIdbKeys(a.indexKey, b.indexKey);
      return cmp !== 0 ? cmp : compareIdbKeys(a.primaryKey, b.primaryKey);
    });
    return entries;
  }

  private createStoreProxy(storeName: string): IDBObjectStore {
    const tx = this;
    const schema = tx.persistentDb.stores.get(storeName)?.schema;
    if (!schema) throw new DOMException(`Object store "${storeName}" not found`, 'NotFoundError');
    const proxy = {
      name: schema.name,
      add(value: unknown) {
        tx.assertWritable();
        return tx.runOp(() => tx.writeRecord(tx.getStaged(storeName), value, false));
      },
      put(value: unknown) {
        tx.assertWritable();
        return tx.runOp(() => tx.writeRecord(tx.getStaged(storeName), value, true));
      },
      get(query: unknown) {
        return tx.runOp(() => {
          const store = tx.getStaged(storeName);
          if (isValidKey(query)) {
            const found = store.records.get(encodeKey(query));
            return found ? cloneValue(found.value) : undefined;
          }
          const matches = Array.from(store.records.values())
            .filter((entry) => matchesQuery(entry.key, query))
            .sort((a, b) => compareIdbKeys(a.key, b.key));
          return matches.length > 0 ? cloneValue(matches[0].value) : undefined;
        });
      },
      getAll(query?: unknown) {
        return tx.runOp(() =>
          Array.from(tx.getStaged(storeName).records.values())
            .filter((entry) => matchesQuery(entry.key, query))
            .sort((a, b) => compareIdbKeys(a.key, b.key))
            .map((entry) => cloneValue(entry.value)),
        );
      },
      delete(query: unknown) {
        tx.assertWritable();
        return tx.runOp(() => {
          const store = tx.getStaged(storeName);
          if (isValidKey(query)) {
            store.records.delete(encodeKey(query));
          } else {
            for (const [encoded, entry] of Array.from(store.records.entries())) {
              if (matchesQuery(entry.key, query)) store.records.delete(encoded);
            }
          }
          return undefined;
        });
      },
      index(indexName: string): IDBIndex {
        const spec = schema.indexes.get(indexName);
        if (!spec) throw new DOMException(`Index "${indexName}" not found on "${schema.name}"`, 'NotFoundError');
        const indexProxy = {
          name: spec.name,
          get(query: unknown) {
            return tx.runOp(() => {
              const entries = tx.indexEntries(tx.getStaged(storeName), spec, query);
              return entries.length > 0 ? cloneValue(entries[0].value) : undefined;
            });
          },
          getKey(query: unknown) {
            return tx.runOp(() => {
              const entries = tx.indexEntries(tx.getStaged(storeName), spec, query);
              return entries.length > 0 ? cloneValue(entries[0].primaryKey) : undefined;
            });
          },
          getAll(query?: unknown) {
            return tx.runOp(() =>
              tx.indexEntries(tx.getStaged(storeName), spec, query).map((entry) => cloneValue(entry.value)),
            );
          },
          openKeyCursor(query?: unknown) {
            tx.assertActive();
            const request = makeRequest<IDBCursor | null>();
            tx.pendingRequests.add(request as FakeRequest<unknown>);
            tx.pendingOps += 1;
            tx.bumpActivity();

            let snapshot: IndexEntry[] | null = null;
            let idx = 0;

            const emitStep = () => {
              queueMicrotask(() => {
                if (tx.state !== 'active') return;
                if (snapshot === null) {
                  snapshot = tx.indexEntries(tx.getStaged(storeName), spec, query);
                }
                const current = snapshot[idx];
                tx.pendingRequests.delete(request as FakeRequest<unknown>);
                tx.pendingOps -= 1;
                if (!current) {
                  request.result = null;
                  tx.bumpActivity();
                  request.onsuccess?.({} as Event);
                  return;
                }
                const cursor = {
                  key: cloneValue(current.indexKey),
                  primaryKey: cloneValue(current.primaryKey),
                  continue() {
                    tx.assertActive();
                    idx += 1;
                    tx.pendingRequests.add(request as FakeRequest<unknown>);
                    tx.pendingOps += 1;
                    tx.bumpActivity();
                    emitStep();
                  },
                };
                request.result = cursor as unknown as IDBCursor;
                tx.bumpActivity();
                request.onsuccess?.({} as Event);
              });
            };

            if (tx.state === 'active') {
              emitStep();
            } else {
              tx.queuedWork.push(emitStep);
            }
            return request as unknown as IDBRequest<IDBCursor | null>;
          },
        };
        return indexProxy as unknown as IDBIndex;
      },
    };
    return proxy as unknown as IDBObjectStore;
  }
}

class FakeDatabaseHandle {
  readonly name: string;
  readonly version: number;
  onversionchange: ((ev: IDBVersionChangeEvent) => void) | null = null;
  closed = false;

  private readonly persistentDb: PersistentDatabase;
  private readonly onClose: (handle: FakeDatabaseHandle) => void;

  constructor(persistentDb: PersistentDatabase, onClose: (handle: FakeDatabaseHandle) => void) {
    this.persistentDb = persistentDb;
    this.name = persistentDb.name;
    this.version = persistentDb.version;
    this.onClose = onClose;
  }

  get objectStoreNames(): DOMStringList {
    const names = Array.from(this.persistentDb.stores.keys());
    return {
      length: names.length,
      contains: (name: string) => this.persistentDb.stores.has(name),
      item: (index: number) => names[index] ?? null,
      [Symbol.iterator]: () => names[Symbol.iterator](),
    } as unknown as DOMStringList;
  }

  createObjectStore(name: string, options?: IDBObjectStoreParameters): IDBObjectStore {
    if (this.persistentDb.stores.has(name)) {
      throw new DOMException(`Object store "${name}" already exists`, 'ConstraintError');
    }
    const schema: StoreSchema = {
      name,
      keyPath: (options?.keyPath as string | string[] | undefined) ?? 'id',
      autoIncrement: Boolean(options?.autoIncrement),
      indexes: new Map(),
    };
    this.persistentDb.stores.set(name, { schema, records: new Map(), nextKey: 1 });
    return {
      createIndex(indexName: string, keyPath: string | string[], indexOptions?: IDBIndexParameters) {
        schema.indexes.set(indexName, {
          name: indexName,
          keyPath,
          unique: Boolean(indexOptions?.unique),
        });
        return {} as IDBIndex;
      },
    } as unknown as IDBObjectStore;
  }

  transaction(storeNames: string | string[], mode: IDBTransactionMode = 'readonly'): IDBTransaction {
    if (this.closed) {
      throw new DOMException('Database connection is closing or closed', 'InvalidStateError');
    }
    const list = Array.isArray(storeNames) ? storeNames : [storeNames];
    return new FakeTransaction(this.persistentDb, list, mode) as unknown as IDBTransaction;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.onClose(this);
  }
}

export interface FakeIndexedDbEnv {
  readonly indexedDB: IDBFactory;
  readonly IDBKeyRange: typeof FakeIDBKeyRange;
  /** Number of times `indexedDB.open` was called. */
  readonly openCount: number;
  /** Number of active open connections. */
  readonly activeConnections: number;
  /**
   * Simulate closing all open database connections (invoking `onversionchange`
   * so `openClipDb` drops its cached handle) while preserving committed
   * persistent backing maps. The next storage call genuinely reopens the DB.
   * Note: this verifies IndexedDB persistence only; it does not reset
   * module-level runtime singletons (such as auth refresh or sync-loop state).
   */
  reopen(): void;
  /** Stores and indexes of a database, for comparing it with a recorded schema. */
  schema(name: string): Record<string, unknown>;
  /** Wipe all databases and close any open handles (for clean test isolation). */
  reset(): void;
}

export function createFakeIndexedDb(): FakeIndexedDbEnv {
  const databases = new Map<string, PersistentDatabase>();
  const openHandles = new Set<FakeDatabaseHandle>();
  let openCount = 0;

  const factory = {
    open(name: string, version?: number): IDBOpenDBRequest {
      openCount += 1;
      const request = makeRequest<IDBDatabase>() as FakeRequest<IDBDatabase> & {
        onupgradeneeded: ((ev: IDBVersionChangeEvent) => void) | null;
      };
      request.onupgradeneeded = null;

      queueMicrotask(() => {
        let persistent = databases.get(name);
        const requestedVersion = version ?? persistent?.version ?? 1;
        const needsUpgrade = !persistent || requestedVersion > persistent.version;
        if (!persistent) {
          persistent = { name, version: requestedVersion, stores: new Map(), txQueue: [] };
          databases.set(name, persistent);
        } else if (needsUpgrade) {
          persistent.version = requestedVersion;
        }

        const handle = new FakeDatabaseHandle(persistent, (closedHandle) => {
          openHandles.delete(closedHandle);
        });
        openHandles.add(handle);
        request.result = handle as unknown as IDBDatabase;
        if (needsUpgrade) {
          request.onupgradeneeded?.({} as IDBVersionChangeEvent);
        }
        request.onsuccess?.({} as Event);
      });

      return request as unknown as IDBOpenDBRequest;
    },
    deleteDatabase(name: string): IDBOpenDBRequest {
      const request = makeRequest<undefined>();
      queueMicrotask(() => {
        databases.delete(name);
        request.onsuccess?.({} as Event);
      });
      return request as unknown as IDBOpenDBRequest;
    },
  };

  return {
    indexedDB: factory as unknown as IDBFactory,
    IDBKeyRange: FakeIDBKeyRange,
    get openCount() {
      return openCount;
    },
    get activeConnections() {
      return openHandles.size;
    },
    schema(name) {
      return Object.fromEntries(
        Array.from(databases.get(name)?.stores ?? [], ([store, { schema }]) => [
          store,
          {
            keyPath: schema.keyPath,
            autoIncrement: schema.autoIncrement,
            indexes: Object.fromEntries(
              Array.from(schema.indexes.values(), ({ name: index, keyPath, unique }) => [index, { keyPath, unique }]),
            ),
          },
        ]),
      );
    },
    reopen() {
      for (const handle of Array.from(openHandles)) {
        handle.onversionchange?.({} as IDBVersionChangeEvent);
        handle.close();
      }
    },
    reset() {
      for (const handle of Array.from(openHandles)) {
        handle.onversionchange?.({} as IDBVersionChangeEvent);
        handle.close();
      }
      databases.clear();
      openCount = 0;
    },
  };
}
