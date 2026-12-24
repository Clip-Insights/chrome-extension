interface IndexSchema {
  keyPath: string | string[];
  unique: boolean;
}
interface StoreSchema {
  keyPath: string | string[];
  autoIncrement: boolean;
  indexes: Record<string, IndexSchema>;
}
type DbSchema = Record<string, StoreSchema>;

const RECORD_INDEXES = {
  bySyncStatus: { keyPath: ['syncStatus', 'createdAt'], unique: false },
  byLastAccessedAt: { keyPath: 'lastAccessedAt', unique: false },
};

const ITEM_STORE: StoreSchema = {
  keyPath: 'id',
  autoIncrement: true,
  indexes: {
    ...RECORD_INDEXES,
    byContent: { keyPath: ['platform', 'contentId'], unique: false },
    byClientId: { keyPath: 'clientId', unique: true },
    byLegacyKey: { keyPath: 'legacyKey', unique: true },
  },
};

const INSIGHT_STORE: StoreSchema = {
  keyPath: 'id',
  autoIncrement: true,
  indexes: { ...RECORD_INDEXES, byContent: { keyPath: ['platform', 'contentId'], unique: true } },
};

const V1: DbSchema = {
  notes: ITEM_STORE,
  screenshots: ITEM_STORE,
  summaries: INSIGHT_STORE,
  keypoints: INSIGHT_STORE,
};

export const CLIP_DB_SCHEMAS: Record<number, DbSchema> = {
  1: V1,
  2: {
    ...V1,
    contentAccess: {
      keyPath: ['platform', 'contentId'],
      autoIncrement: false,
      indexes: { byLastOpenedAt: { keyPath: 'lastOpenedAt', unique: false } },
    },
  },
};
