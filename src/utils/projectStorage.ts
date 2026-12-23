import { StoryProject } from '../types/story';

export interface UserProfile {
  displayName: string;
  role: string;
  email: string;
}

export interface PersistedWorkspaceData {
  projects: StoryProject[];
  currentProjectId: string;
  lastSavedAt: string;
  userProfile: UserProfile;
  source: 'indexeddb' | 'localstorage' | 'default';
}

export interface WorkspaceBackupPayload {
  format: 'screencraft-workspace-backup';
  version: 1;
  exportedAt: string;
  userProfile: UserProfile;
  currentProjectId: string;
  projects: StoryProject[];
}

export const LEGACY_STORAGE_KEY_PROJECTS = 'adobe_story_projects_v1';
export const LEGACY_STORAGE_KEY_CURRENT_ID = 'adobe_story_current_project_id';
export const LEGACY_STORAGE_KEY_LAST_SAVED = 'adobe_story_last_saved_at';
export const STORAGE_KEY_USER_PROFILE = 'screencraft_user_profile_v1';

const DB_NAME = 'screencraft_studio_db';
const DB_VERSION = 1;
const STORE_NAME = 'workspace';

const KEY_PROJECTS = 'projects';
const KEY_CURRENT_ID = 'currentProjectId';
const KEY_LAST_SAVED = 'lastSavedAt';
const KEY_USER_PROFILE = 'userProfile';

export const DEFAULT_USER_PROFILE: UserProfile = {
  displayName: 'Writer',
  role: 'Screenwriter / Showrunner',
  email: '',
};

let dbPromise: Promise<IDBDatabase> | null = null;

function openWorkspaceDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable in this browser.'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error('Failed to open IndexedDB workspace database.'));
    };
  });

  return dbPromise;
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await openWorkspaceDb();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error || new Error(`Failed reading "${key}" from IndexedDB.`));
  });
}

async function idbSetBatch(entries: Array<[string, unknown]>): Promise<void> {
  const db = await openWorkspaceDb();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const [key, value] of entries) {
      store.put(value, key);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed writing workspace to IndexedDB.'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB write transaction aborted.'));
  });
}

export async function idbClearWorkspace(): Promise<void> {
  const db = await openWorkspaceDb();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed clearing IndexedDB workspace.'));
  });
}

export function loadLocalUserProfile(): UserProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_USER_PROFILE);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return {
          displayName:
            typeof parsed.displayName === 'string' && parsed.displayName.trim()
              ? parsed.displayName.trim()
              : DEFAULT_USER_PROFILE.displayName,
          role:
            typeof parsed.role === 'string' ? parsed.role.trim() : DEFAULT_USER_PROFILE.role,
          email: typeof parsed.email === 'string' ? parsed.email.trim() : '',
        };
      }
    }
  } catch {
    // ignore storage read issues
  }
  return { ...DEFAULT_USER_PROFILE };
}

export function saveLocalUserProfile(profile: UserProfile): void {
  try {
    localStorage.setItem(STORAGE_KEY_USER_PROFILE, JSON.stringify(profile));
  } catch {
    // ignore localStorage quota issues; IndexedDB stores canonical copy
  }
}

export function mergeLegacyProjectFields(
  projects: StoryProject[],
  sampleProjects: StoryProject[]
): StoryProject[] {
  return projects.map((proj) => {
    const sampleMatch = sampleProjects.find((sp) => sp.id === proj.id);
    if (
      Array.isArray(proj.crewMembers) &&
      (proj.characterRelationships !== undefined || !sampleMatch?.characterRelationships)
    ) {
      return proj;
    }
    return {
      ...proj,
      crewMembers: Array.isArray(proj.crewMembers)
        ? proj.crewMembers
        : sampleMatch?.crewMembers || [],
      ...(proj.characterRelationships === undefined && sampleMatch?.characterRelationships
        ? { characterRelationships: sampleMatch.characterRelationships }
        : {}),
    };
  });
}

export function loadLegacyProjectsSync(sampleProjects: StoryProject[]): {
  projects: StoryProject[];
  currentProjectId: string;
  lastSavedAt: string;
  userProfile: UserProfile;
  hadSavedData: boolean;
} {
  let projects: StoryProject[] = sampleProjects;
  let hadSavedData = false;
  try {
    const saved = localStorage.getItem(LEGACY_STORAGE_KEY_PROJECTS);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        projects = mergeLegacyProjectFields(parsed, sampleProjects);
        hadSavedData = true;
      }
    }
  } catch {
    // ignore corrupt localStorage
  }

  let currentProjectId = projects[0]?.id || 'cos-intro';
  try {
    const savedId = localStorage.getItem(LEGACY_STORAGE_KEY_CURRENT_ID);
    if (savedId && projects.some((p) => p.id === savedId)) {
      currentProjectId = savedId;
    }
  } catch {
    // fallback
  }

  let lastSavedAt = new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  try {
    const savedTime = localStorage.getItem(LEGACY_STORAGE_KEY_LAST_SAVED);
    if (savedTime) lastSavedAt = savedTime;
  } catch {
    // fallback
  }

  return {
    projects,
    currentProjectId,
    lastSavedAt,
    userProfile: loadLocalUserProfile(),
    hadSavedData,
  };
}

export async function loadWorkspaceFromIndexedDb(
  sampleProjects: StoryProject[]
): Promise<PersistedWorkspaceData> {
  try {
    const [idbProjects, idbCurrentId, idbLastSaved, idbProfile] = await Promise.all([
      idbGet<StoryProject[]>(KEY_PROJECTS),
      idbGet<string>(KEY_CURRENT_ID),
      idbGet<string>(KEY_LAST_SAVED),
      idbGet<UserProfile>(KEY_USER_PROFILE),
    ]);

    if (Array.isArray(idbProjects) && idbProjects.length > 0) {
      const merged = mergeLegacyProjectFields(idbProjects, sampleProjects);
      const validId =
        idbCurrentId && merged.some((p) => p.id === idbCurrentId)
          ? idbCurrentId
          : merged[0].id;
      const profile = idbProfile?.displayName
        ? idbProfile
        : loadLocalUserProfile();

      return {
        projects: merged,
        currentProjectId: validId,
        lastSavedAt:
          idbLastSaved ||
          new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        userProfile: profile,
        source: 'indexeddb',
      };
    }

    // Transparent migration from legacy localStorage
    const legacy = loadLegacyProjectsSync(sampleProjects);
    await saveWorkspaceToIndexedDb({
      projects: legacy.projects,
      currentProjectId: legacy.currentProjectId,
      lastSavedAt: legacy.lastSavedAt,
      userProfile: legacy.userProfile,
    });

    return {
      projects: legacy.projects,
      currentProjectId: legacy.currentProjectId,
      lastSavedAt: legacy.lastSavedAt,
      userProfile: legacy.userProfile,
      source: legacy.hadSavedData ? 'localstorage' : 'default',
    };
  } catch {
    const legacy = loadLegacyProjectsSync(sampleProjects);
    return {
      projects: legacy.projects,
      currentProjectId: legacy.currentProjectId,
      lastSavedAt: legacy.lastSavedAt,
      userProfile: legacy.userProfile,
      source: legacy.hadSavedData ? 'localstorage' : 'default',
    };
  }
}

export async function saveWorkspaceToIndexedDb(payload: {
  projects: StoryProject[];
  currentProjectId: string;
  lastSavedAt: string;
  userProfile: UserProfile;
}): Promise<{ engine: 'indexeddb' | 'localstorage'; bytes: number }> {
  const serialized = JSON.stringify(payload.projects);
  const bytes = new Blob([serialized]).size;

  saveLocalUserProfile(payload.userProfile);

  try {
    await idbSetBatch([
      [KEY_PROJECTS, payload.projects],
      [KEY_CURRENT_ID, payload.currentProjectId],
      [KEY_LAST_SAVED, payload.lastSavedAt],
      [KEY_USER_PROFILE, payload.userProfile],
    ]);
    return { engine: 'indexeddb', bytes };
  } catch {
    // Fallback to localStorage if IndexedDB is blocked
    localStorage.setItem(LEGACY_STORAGE_KEY_PROJECTS, serialized);
    localStorage.setItem(LEGACY_STORAGE_KEY_CURRENT_ID, payload.currentProjectId);
    localStorage.setItem(LEGACY_STORAGE_KEY_LAST_SAVED, payload.lastSavedAt);
    return { engine: 'localstorage', bytes };
  }
}

export function estimateSerializedBytes(projects: StoryProject[]): number {
  try {
    return new Blob([JSON.stringify(projects)]).size;
  } catch {
    return 0;
  }
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function downloadWorkspaceBackup(
  projects: StoryProject[],
  currentProjectId: string,
  userProfile: UserProfile
): { filename: string; bytes: number } {
  const payload: WorkspaceBackupPayload = {
    format: 'screencraft-workspace-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    userProfile,
    currentProjectId,
    projects,
  };
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = `screencraft-backup-${dateStamp}.json`;

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  return { filename, bytes: blob.size };
}

export function parseWorkspaceBackupJson(rawJson: string): WorkspaceBackupPayload {
  const parsed = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Backup file is not a valid JSON object.');
  }

  // Support both full workspace backups and single exported project JSON files
  if (
    parsed.format === 'screencraft-workspace-backup' &&
    Array.isArray(parsed.projects) &&
    parsed.projects.length > 0
  ) {
    const validProjects = parsed.projects.filter(
      (p: unknown): p is StoryProject =>
        !!p &&
        typeof p === 'object' &&
        typeof (p as StoryProject).id === 'string' &&
        typeof (p as StoryProject).title === 'string' &&
        Array.isArray((p as StoryProject).elements) &&
        Array.isArray((p as StoryProject).scenes)
    );
    if (validProjects.length === 0) {
      throw new Error('Backup contains no valid ScreenCraft projects.');
    }
    return {
      format: 'screencraft-workspace-backup',
      version: 1,
      exportedAt:
        typeof parsed.exportedAt === 'string'
          ? parsed.exportedAt
          : new Date().toISOString(),
      userProfile:
        parsed.userProfile &&
        typeof parsed.userProfile === 'object' &&
        typeof parsed.userProfile.displayName === 'string'
          ? {
              displayName: parsed.userProfile.displayName.trim() || 'Writer',
              role:
                typeof parsed.userProfile.role === 'string'
                  ? parsed.userProfile.role.trim()
                  : '',
              email:
                typeof parsed.userProfile.email === 'string'
                  ? parsed.userProfile.email.trim()
                  : '',
            }
          : loadLocalUserProfile(),
      currentProjectId:
        typeof parsed.currentProjectId === 'string' &&
        validProjects.some((p: StoryProject) => p.id === parsed.currentProjectId)
          ? parsed.currentProjectId
          : validProjects[0].id,
      projects: validProjects,
    };
  }

  throw new Error(
    'Unrecognized backup format. Please select a ScreenCraft workspace backup (.json).'
  );
}
