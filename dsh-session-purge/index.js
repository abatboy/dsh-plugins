/**
 * Host half of `@local/dsh-session-purge`.
 *
 * Owns the destructive side of the feature: two authenticated, on-demand HTTP
 * routes the Web client calls when the user confirms a session purge.
 *
 *   POST /api/dsh-session-purge/scan    describe one session and every file
 *                                       DSH stored for it (attachments),
 *                                       flagging objects other sessions also
 *                                       reference so they are never offered
 *                                       for deletion.
 *   POST /api/dsh-session-purge/delete  stop the session's work, drop its
 *                                       workspace accounting, remove its
 *                                       durable log directory, its projection
 *                                       cache document and the confirmed
 *                                       attachment objects.
 *
 * There is no subscription, no timer and no projection here: nothing runs
 * while the page is idle. The search index (`dsh-session-query-sqlite`)
 * reconciles itself against session persistence and drops rows of removed
 * sessions, and reading state is memory-only, so no third store needs
 * cleaning by hand.
 *
 * Zero package imports on purpose: a profile-installed bundle reads only
 * what the Host composition exposes through Cordis services and `node:`.
 */

import { readdir, rm, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

/** Route the browser half calls to describe a purge candidate. */
const SCAN_PATH = '/api/dsh-session-purge/scan';

/** Route the browser half calls to execute a confirmed purge. */
const DELETE_PATH = '/api/dsh-session-purge/delete';

/** Session ids are opaque; accept only a conservative, header-safe charset. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** The durable log file names this backend writes; the directory is theirs. */
const LOG_FILE = /^session(\.v\d+)?\.jsonl(\.zstd)?$/;

/** Content-addressed attachment object layout below the attachments root. */
const OBJECT_PATH = /\/attachments\/v1\/objects\/[0-9a-f]{2}\/[0-9a-f]{64}$/;

/** Per-name alias of a stored file attachment; the digest names its object. */
const FILE_ALIAS = /\/attachments\/v1\/files\/([0-9a-f]{2})\/([0-9a-f]{64})\/[^/]+$/;

/** Attachment ids are sha256 digests; refuse anything else as a path seed. */
const DIGEST = /^[0-9a-f]{64}$/;

/** How many session logs the shared-reference scan reads at once. */
const SCAN_CONCURRENCY = 4;

/** Upper bound on the file list a delete request may carry. */
const MAX_DELETE_PATHS = 500;

/* ------------------------------------------------------------------ shared */

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Read one buffered JSON request body.
 * @param request - the fetch request on the authenticated route.
 * @returns the parsed object, or null when the body is not JSON.
 */
async function readBody(request) {
  let text;
  try {
    text = await request.text();
  } catch {
    return null;
  }
  if (text === '') return {};
  try {
    const parsed = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Collect attachment references (image and file content blocks) from a
 * session log, walking every nested value so forks, tool results and
 * message content all contribute.
 * @param events - durable events in sequence order.
 * @param into - accumulator Map keyed by `kind:attachmentId`.
 * @returns the same accumulator.
 */
function collectAttachmentRefs(events, into) {
  const walk = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    const attachment = value.attachment;
    if (
      (value.type === 'image' || value.type === 'file')
      && attachment !== null && typeof attachment === 'object'
      && typeof attachment.attachmentId === 'string' && DIGEST.test(attachment.attachmentId)
    ) {
      const key = `${value.type}:${attachment.attachmentId}`;
      if (!into.has(key)) {
        into.set(key, {
          kind: value.type,
          attachmentId: attachment.attachmentId,
          name: typeof attachment.name === 'string' && attachment.name !== '' ? attachment.name : undefined,
          bytes: Number.isSafeInteger(attachment.bytes) && attachment.bytes >= 0 ? attachment.bytes : undefined,
        });
      }
    }
    for (const key of Object.keys(value)) walk(value[key]);
  };
  for (const event of events) walk(event);
  return into;
}

/**
 * The session and every session descended from it, breadth first: subagent
 * and side sessions belong to the parent's story and must go with it.
 * @param scope - injected Host services.
 * @param sessionId - the session named by the request.
 * @returns the purge set in deterministic order.
 */
async function purgeSetOf(scope, sessionId) {
  const list = await scope.sessionPersistence.list();
  const headers = new Map(list.map((snapshot) => [snapshot.header.id, snapshot.header]));
  const children = new Map();
  for (const header of headers.values()) {
    const parent = header.parentSession;
    if (typeof parent !== 'string') continue;
    // Only sessions the parent spawned as its own work go with it: subagent
    // and side runs and rewound branches. A fork is the user's own copy of
    // the conversation and survives the parent's deletion.
    if (header.origin !== 'subagent' && header.origin !== 'side' && header.origin !== 'rewind') continue;
    const bucket = children.get(parent);
    if (bucket === undefined) children.set(parent, [header.id]);
    else bucket.push(header.id);
  }
  const set = [sessionId];
  const seen = new Set(set);
  for (let index = 0; index < set.length; index += 1) {
    const bucket = children.get(set[index]);
    if (bucket === undefined) continue;
    for (const id of bucket) {
      if (seen.has(id)) continue;
      seen.add(id);
      set.push(id);
    }
  }
  return set;
}

/** Read every id's attachment references with a bounded worker pool. */
async function readRefs(scope, ids, onRefs, onError) {
  let cursor = 0;
  const worker = async () => {
    while (cursor < ids.length) {
      const id = ids[cursor];
      cursor += 1;
      try {
        const snapshot = await scope.sessionQuery.readSession(id);
        onRefs(id, collectAttachmentRefs(Array.isArray(snapshot?.events) ? snapshot.events : [], new Map()));
      } catch (error) {
        onError(id, error);
      }
    }
  };
  const workers = [];
  for (let index = 0; index < Math.min(SCAN_CONCURRENCY, ids.length); index += 1) workers.push(worker());
  await Promise.all(workers);
}

/** The DSH home this Host process stores derived caches under. */
function homeDir() {
  const env = process.env.DSH_HOME;
  if (typeof env === 'string' && env.trim() !== '') return env.trim();
  return path.join(os.homedir(), '.dsh');
}

/** One session's projection-cache document; derived data, disposable. */
function projectionCacheFile(sessionId) {
  return path.join(homeDir(), 'storages', 'session_projcache', 'sessions', `${sessionId}.json`);
}

/**
 * The canonical immutable object behind one unlinkable path: image objects
 * name themselves; a file alias resolves to the digest's shared object, which
 * must go with the alias or the bytes would survive the purge.
 * @param target - an absolute path accepted by either pattern above.
 * @returns every absolute path the purge may unlink for this target.
 */
function objectPathsFor(target) {
  if (OBJECT_PATH.test(target)) return [target];
  const alias = FILE_ALIAS.exec(target);
  if (alias === null) return [];
  const root = target.slice(0, target.lastIndexOf('/attachments/v1/'));
  return [target, `${root}/attachments/v1/file-objects/${alias[1]}/${alias[2]}`];
}

/* -------------------------------------------------------------------- scan */

/**
 * Describe one purge candidate: its accounting state, its durable directory,
 * and every attachment object DSH stored for it or its descendants, split by
 * whether another session references the same object.
 * @param scope - injected Host services.
 * @param request - the fetch request.
 * @returns the JSON response the dialog renders.
 */
async function handleScan(scope, request) {
  const body = await readBody(request);
  if (body === null || typeof body.sessionId !== 'string' || !SESSION_ID.test(body.sessionId)) {
    return json(400, { ok: false, error: 'bad-request' });
  }
  const sessionId = body.sessionId;

  let snapshot;
  try {
    snapshot = await scope.sessionPersistence.stat(sessionId);
  } catch (error) {
    return json(500, { ok: false, error: 'stat-failed', code: messageOf(error) });
  }
  if (snapshot === undefined) return json(404, { ok: false, error: 'session-not-found' });

  const set = await purgeSetOf(scope, sessionId);
  const setIds = new Set(set);

  // References of the purge set, in set order so the list stays stable.
  const targetRefs = new Map();
  const descendantTitles = [];
  for (const id of set) {
    if (id !== sessionId) descendantTitles.push({ id, title: '' });
    try {
      const read = await scope.sessionQuery.readSession(id);
      collectAttachmentRefs(Array.isArray(read?.events) ? read.events : [], targetRefs);
    } catch {
      // An unreadable log contributes no references; the delete path still
      // removes its directory.
    }
  }
  for (const entry of descendantTitles) {
    try {
      const titled = await scope.sessionQuery.readTitle(entry.id);
      entry.title = typeof titled?.title === 'string' ? titled.title : '';
    } catch {
      // A titleless descendant is listed by its id.
    }
  }

  // References held outside the purge set: those objects stay behind, because
  // deleting them would break the sessions that keep referencing them.
  const stored = await scope.sessionPersistence.list();
  const storedIds = stored.map((entry) => entry.header.id);
  // Forks are the user's own copies of the conversation: they survive the
  // purge, and the dialog says so instead of leaving them a surprise.
  const derivedOrigins = new Set(['subagent', 'side', 'rewind']);
  const purgeIds = new Set(set);
  let forkCount = 0;
  for (const entry of stored) {
    if (!purgeIds.has(entry.header.parentSession)) continue;
    if (derivedOrigins.has(entry.header.origin)) continue;
    forkCount += 1;
  }
  const liveIds = scope.sessions === undefined || typeof scope.sessions.list !== 'function'
    ? []
    : scope.sessions.list().map((session) => session.id);
  const others = [...new Set([...storedIds, ...liveIds])].filter((id) => !setIds.has(id));
  const sharedWith = new Map();
  let scanErrors = 0;
  await readRefs(scope, others, (id, refs) => {
    for (const key of refs.keys()) {
      const bucket = sharedWith.get(key);
      if (bucket === undefined) sharedWith.set(key, [id]);
      else bucket.push(id);
    }
  }, () => {
    scanErrors += 1;
  });

  const files = [];
  for (const [key, ref] of targetRefs) {
    let hostPath;
    try {
      hostPath = ref.kind === 'image'
        ? scope.attachments.imageHostPath({ attachmentId: ref.attachmentId })
        : scope.attachments.fileHostPath({ attachmentId: ref.attachmentId, name: ref.name });
    } catch {
      continue;
    }
    if (typeof hostPath !== 'string' || hostPath === '') continue;
    let size = null;
    try {
      size = (await stat(hostPath)).size;
    } catch {
      size = null;
    }
    const holders = sharedWith.get(key);
    files.push({
      id: ref.attachmentId,
      kind: ref.kind,
      name: ref.name ?? path.basename(hostPath),
      bytes: ref.bytes,
      path: hostPath,
      size,
      exists: size !== null,
      shared: holders !== undefined && holders.length > 0,
      sharedWith: holders === undefined ? [] : holders.slice(0, 3),
    });
  }
  files.sort((left, right) => left.kind.localeCompare(right.kind) || left.name.localeCompare(right.name));

  // The durable directory is the log file's parent; refuse to describe one
  // whose log name this plugin does not recognize.
  const locationPath = typeof snapshot.location?.path === 'string' ? snapshot.location.path : '';
  const recognized = locationPath !== '' && LOG_FILE.test(path.basename(locationPath));
  const sessionDir = recognized ? path.dirname(locationPath) : null;
  const sessionFiles = [];
  if (sessionDir !== null) {
    try {
      for (const entry of await readdir(sessionDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        try {
          const fileStat = await stat(path.join(sessionDir, entry.name));
          sessionFiles.push({ name: entry.name, size: fileStat.size });
        } catch {
          sessionFiles.push({ name: entry.name, size: null });
        }
      }
    } catch {
      // A missing directory simply has no files to list.
    }
  }

  const registry = scope.workspaceRegistry;
  const archived = Array.isArray(registry?.archivedSessionIds) && registry.archivedSessionIds.includes(sessionId);
  const pinned = Array.isArray(registry?.pinnedSessionIds) && registry.pinnedSessionIds.includes(sessionId);
  const agent = scope.agents?.get?.(sessionId);
  let title = '';
  try {
    const titled = await scope.sessionQuery.readTitle(sessionId);
    title = typeof titled?.title === 'string' ? titled.title : '';
  } catch {
    title = '';
  }

  return json(200, {
    ok: true,
    session: {
      id: sessionId,
      title,
      archived,
      pinned,
      live: agent !== undefined,
      running: agent?.status === 'running',
      descendantCount: set.length - 1,
      descendants: descendantTitles,
      forkCount,
    },
    sessionDir,
    sessionFiles,
    files,
    scanned: others.length + set.length,
    scanErrors,
  });
}

/* ------------------------------------------------------------------ delete */

/**
 * Execute one confirmed purge: stop work, drop accounting, remove the durable
 * directories and cache documents, then unlink the confirmed attachment
 * objects. Every step reports its own failures; one bad session never hides
 * the others' progress.
 * @param scope - injected Host services.
 * @param request - the fetch request carrying the confirmed file paths.
 * @returns the JSON summary the dialog reports.
 */
async function handleDelete(scope, request) {
  const body = await readBody(request);
  if (body === null || typeof body.sessionId !== 'string' || !SESSION_ID.test(body.sessionId)) {
    return json(400, { ok: false, error: 'bad-request' });
  }
  const sessionId = body.sessionId;
  const rawPaths = Array.isArray(body.paths) ? body.paths : [];
  if (rawPaths.length > MAX_DELETE_PATHS) return json(400, { ok: false, error: 'too-many-paths' });

  let snapshot;
  try {
    snapshot = await scope.sessionPersistence.stat(sessionId);
  } catch (error) {
    return json(500, { ok: false, error: 'stat-failed', code: messageOf(error) });
  }
  if (snapshot === undefined) return json(404, { ok: false, error: 'session-not-found' });

  // Only content-addressed attachment objects are ever unlinkable, whatever
  // the client sends back.
  const paths = [];
  let rejected = 0;
  for (const candidate of rawPaths) {
    if (typeof candidate === 'string' && path.isAbsolute(candidate)
      && (OBJECT_PATH.test(candidate) || FILE_ALIAS.test(candidate))) paths.push(candidate);
    else rejected += 1;
  }

  const set = await purgeSetOf(scope, sessionId);
  const purged = [];
  const failed = [];
  const deletedFiles = [];

  for (const id of set) {
    try {
      const agent = scope.agents?.get?.(id);
      if (agent !== undefined && agent.status === 'running') {
        try {
          agent.cancel({ kind: 'user' });
        } catch {
          // A cancel that cannot start still leaves the purge below viable.
        }
      }
      // Archiving with stopActivity is the supported way to halt a session's
      // work: it cancels the running turn and lets every activity provider
      // (jobs, schedules, subagents) release the session before it goes away.
      try {
        await scope.workspaceRegistry.archiveSession(id, { stopActivity: true });
      } catch {
        // Unknown or already-gone sessions have nothing to stop.
      }
      for (const workspace of scope.workspaceRegistry.list()) {
        if (Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(id)) {
          try {
            await workspace.detachSession(id);
          } catch {
            failed.push({ id, error: 'detach-failed' });
          }
        }
      }
      const current = await scope.sessionPersistence.stat(id);
      if (current !== undefined) {
        const locationPath = typeof current.location?.path === 'string' ? current.location.path : '';
        if (locationPath !== '' && LOG_FILE.test(path.basename(locationPath))) {
          await rm(path.dirname(locationPath), { recursive: true, force: true });
        }
      }
      try {
        await unlink(projectionCacheFile(id));
      } catch {
        // Derived cache: absence is success.
      }
      try {
        await scope.workspaceRegistry.unarchiveSession(id);
      } catch {
        // The id is gone from every surface already; nothing to restore.
      }
      purged.push(id);
    } catch (error) {
      failed.push({ id, error: messageOf(error) });
    }
  }

  for (const file of paths) {
    let failure = null;
    for (const target of objectPathsFor(file)) {
      try {
        await unlink(target);
        deletedFiles.push(target);
      } catch (error) {
        const missing = error !== null && typeof error === 'object' && error.code === 'ENOENT';
        if (!missing && failure === null) failure = messageOf(error);
      }
    }
    if (failure !== null) failed.push({ path: file, error: failure });
  }

  return json(200, {
    ok: failed.length === 0,
    purged,
    deletedFiles,
    failed,
    rejected,
  });
}

/* ------------------------------------------------------------------ plugin */

export function apply(ctx, config) {
  // Both halves are optional at composition level: without the web connection
  // or the session services the plugin stays loaded but mounts no routes, and
  // the client simply keeps its error state.
  if (typeof ctx.inject !== 'function') return;
  ctx.inject(
    ['connection', 'sessionPersistence', 'sessionQuery', 'workspaceRegistry', 'agents', 'attachments', 'sessions'],
    (scope) => {
      const disposers = [];
      disposers.push(scope.connection.fetch.register({
        path: SCAN_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => handleScan(scope, request),
      }));
      disposers.push(scope.connection.fetch.register({
        path: DELETE_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => handleDelete(scope, request),
      }));
      return async () => {
        for (const dispose of disposers) await dispose();
      };
    },
  );
}

export { SCAN_PATH, DELETE_PATH };

/** Exposed for the package's own tests only; not part of the plugin contract. */
export const __internals = {
  handleScan,
  handleDelete,
  purgeSetOf,
  objectPathsFor,
  collectAttachmentRefs,
  SCAN_PATH,
  DELETE_PATH,
};
