/**
 * Functional test for the Host half against a fabricated composition:
 * a temp DSH home with session directories, attachment objects and a
 * projection-cache document. Verifies the scan description and the purge
 * sequence end to end without a browser or a live Host.
 * Run: ELECTRON_RUN_AS_NODE=1 <node> test/purge.test.mjs
 */
import { mkdtemp, mkdir, writeFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { __internals } from '../index.js';

const { handleScan, handleDelete, purgeSetOf, objectPathsFor, collectAttachmentRefs } = __internals;

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

function request(body) {
  return { text: async () => JSON.stringify(body) };
}

async function bodyOf(response) {
  return JSON.parse(await response.text());
}

/** Fabricated Host services over one temp home. */
async function makeScope(root) {
  const sessionsRoot = path.join(root, 'sessions');
  const cwdDir = path.join(sessionsRoot, '--project--');
  const dirs = new Map();
  const headers = new Map();
  const logs = new Map();
  const titles = new Map();
  const live = new Map();

  const addSession = async (id, options = {}) => {
    const dir = path.join(cwdDir, id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'session.v4.jsonl.zstd'), 'log', 'utf8');
    await writeFile(path.join(dir, 'session.lock'), '', 'utf8');
    dirs.set(id, dir);
    headers.set(id, {
      id,
      version: 4,
      createdAt: Date.now(),
      cwd: '/project',
      parentSession: options.parentSession,
      origin: options.origin,
      isSeeded: false,
    });
    logs.set(id, options.events ?? []);
    titles.set(id, options.title ?? '');
    return dir;
  };

  const calls = [];
  const workspaces = [
    {
      id: 'ws-1',
      path: '/project',
      sessionIds: [],
      async detachSession(id) {
        calls.push(['detach', id]);
        this.sessionIds = this.sessionIds.filter((entry) => entry !== id);
      },
    },
  ];

  const scope = {
    calls,
    sessionPersistence: {
      async stat(id) {
        if (!headers.has(id)) return undefined;
        return {
          header: headers.get(id),
          revision: 'r1',
          location: { kind: 'jsonl', path: path.join(dirs.get(id), 'session.v4.jsonl.zstd') },
        };
      },
      async list() {
        return [...headers.values()].map((header) => ({ header, revision: 'r1' }));
      },
    },
    sessionQuery: {
      async readSession(id) {
        if (!logs.has(id)) throw new Error('no log');
        return { events: logs.get(id), inheritedEventCount: 0 };
      },
      async readTitle(id) {
        return { title: titles.get(id) ?? '' };
      },
    },
    workspaceRegistry: {
      archivedSessionIds: [],
      pinnedSessionIds: [],
      list() {
        return workspaces;
      },
      async archiveSession(id, options) {
        calls.push(['archive', id, options.stopActivity === true]);
      },
      async unarchiveSession(id) {
        calls.push(['unarchive', id]);
      },
    },
    agents: {
      get(id) {
        return live.get(id);
      },
    },
    attachments: {
      imageHostPath(ref) {
        return path.join(root, 'attachments', 'v1', 'objects', DIGEST_A.slice(0, 2), ref.attachmentId);
      },
      fileHostPath(ref) {
        return path.join(root, 'attachments', 'v1', 'files', ref.attachmentId.slice(0, 2), ref.attachmentId, ref.name);
      },
    },
    sessions: {
      list() {
        return [...live.values()];
      },
    },
  };

  return { scope, addSession, dirs, headers, workspaces, calls, live };
}

function imageEvent(id) {
  return {
    type: 'user/message',
    seq: 0,
    time: 1,
    data: {
      message: {
        role: 'user',
        content: [{ type: 'image', attachment: { attachmentId: id, mediaType: 'image/png', bytes: 10 } }],
      },
    },
  };
}

function fileEvent(id, name) {
  return {
    type: 'tool/result',
    seq: 1,
    time: 2,
    data: {
      message: {
        role: 'tool',
        content: [{ type: 'file', attachment: { attachmentId: id, name, bytes: 20 } }],
      },
    },
  };
}

async function main() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-purge-test-'));
  // The Host resolves the projection-cache document under DSH_HOME; point it
  // at the temp home so the test never touches the real one.
  process.env.DSH_HOME = root;
  try {
    const setup = await makeScope(root);
    const { scope, addSession, dirs, workspaces, calls } = setup;

    // One purge candidate with an exclusive and a shared attachment, a
    // subagent child, and a fork that must survive.
    const s1 = 'session-11111111-1111-1111-1111-111111111111';
    const child = 'session-22222222-2222-2222-2222-222222222222';
    const fork = 'session-33333333-3333-3333-3333-333333333333';
    const other = 'session-44444444-4444-4444-4444-444444444444';
    await addSession(s1, {
      title: 'Purge target',
      events: [imageEvent(DIGEST_A), fileEvent(DIGEST_B, 'report.txt')],
    });
    await addSession(child, { parentSession: s1, origin: 'subagent' });
    await addSession(fork, { parentSession: s1 });
    await addSession(other, { events: [imageEvent(DIGEST_A)] });
    workspaces[0].sessionIds = [s1, other];

    // Attachment objects on disk: one image object, one file alias + object.
    const objectsRoot = path.join(root, 'attachments', 'v1');
    await mkdir(path.join(objectsRoot, 'objects', DIGEST_A.slice(0, 2)), { recursive: true });
    await writeFile(path.join(objectsRoot, 'objects', DIGEST_A.slice(0, 2), DIGEST_A), 'img', 'utf8');
    await mkdir(path.join(objectsRoot, 'files', DIGEST_B.slice(0, 2), DIGEST_B), { recursive: true });
    await writeFile(path.join(objectsRoot, 'files', DIGEST_B.slice(0, 2), DIGEST_B, 'report.txt'), 'file', 'utf8');
    await mkdir(path.join(objectsRoot, 'file-objects', DIGEST_B.slice(0, 2)), { recursive: true });
    await writeFile(path.join(objectsRoot, 'file-objects', DIGEST_B.slice(0, 2), DIGEST_B), 'file', 'utf8');

    // Projection-cache document for the target.
    const cacheDir = path.join(root, 'storages', 'session_projcache', 'sessions');
    await mkdir(cacheDir, { recursive: true });
    await writeFile(path.join(cacheDir, `${s1}.json`), '{}', 'utf8');

    /* ---- pure helpers ---- */
    const refs = collectAttachmentRefs([imageEvent(DIGEST_A), fileEvent(DIGEST_B, 'report.txt')], new Map());
    assert.equal(refs.size, 2);
    assert.equal(refs.get(`image:${DIGEST_A}`).name, undefined);
    assert.equal(refs.get(`file:${DIGEST_B}`).name, 'report.txt');
    assert.deepEqual(objectPathsFor(path.join(objectsRoot, 'objects', 'aa', DIGEST_A)).length, 1);
    assert.equal(
      objectPathsFor(path.join(objectsRoot, 'files', 'bb', DIGEST_B, 'report.txt'))[1],
      path.join(objectsRoot, 'file-objects', 'bb', DIGEST_B),
    );
    assert.deepEqual(objectPathsFor('/tmp/elsewhere'), []);

    const set = await purgeSetOf(scope, s1);
    assert.deepEqual([...set].sort(), [s1, child].sort());

    /* ---- scan ---- */
    const scan = await bodyOf(await handleScan(scope, request({ sessionId: s1 })));
    assert.equal(scan.ok, true);
    assert.equal(scan.session.title, 'Purge target');
    assert.equal(scan.session.descendantCount, 1);
    assert.deepEqual(scan.session.descendants, [{ id: child, title: '' }]);
    // The fork of the target survives the purge and is reported, not deleted.
    assert.equal(scan.session.forkCount, 1);
    assert.equal(scan.sessionFiles.length, 2);
    const byKind = Object.fromEntries(scan.files.map((file) => [file.id, file]));
    assert.equal(byKind[DIGEST_A].shared, true);
    assert.deepEqual(byKind[DIGEST_A].sharedWith, [other]);
    assert.equal(byKind[DIGEST_B].shared, false);
    assert.equal(byKind[DIGEST_B].exists, true);
    assert.equal(byKind[DIGEST_A].exists, true);

    const missing = await bodyOf(await handleScan(scope, request({ sessionId: 'session-nope' })));
    assert.equal(missing.ok, false);
    const bad = await handleScan(scope, request({ sessionId: '../escape' }));
    assert.equal(bad.status, 400);

    /* ---- delete ---- */
    const alias = path.join(objectsRoot, 'files', DIGEST_B.slice(0, 2), DIGEST_B, 'report.txt');
    const deleted = await bodyOf(await handleDelete(scope, request({ sessionId: s1, paths: [alias, '/tmp/elsewhere'] })));
    assert.equal(deleted.ok, true);
    assert.equal(deleted.rejected, 1);
    assert.deepEqual(deleted.purged.sort(), [s1, child].sort());
    assert.equal(deleted.deletedFiles.includes(alias), true);
    assert.equal(deleted.deletedFiles.includes(path.join(objectsRoot, 'file-objects', DIGEST_B.slice(0, 2), DIGEST_B)), true);
    await assert.rejects(stat(dirs.get(s1)));
    await assert.rejects(stat(dirs.get(child)));
    await assert.rejects(stat(path.join(objectsRoot, 'file-objects', DIGEST_B.slice(0, 2), DIGEST_B)));
    // The shared image object and the fork survive.
    await stat(path.join(objectsRoot, 'objects', DIGEST_A.slice(0, 2), DIGEST_A));
    await stat(dirs.get(fork));
    await assert.rejects(stat(path.join(cacheDir, `${s1}.json`)));
    assert.equal(workspaces[0].sessionIds.includes(s1), false);
    assert.equal(workspaces[0].sessionIds.includes(other), true);
    const kinds = calls.map((call) => call[0]);
    assert.equal(kinds.filter((kind) => kind === 'archive').length, 2);
    assert.equal(kinds.filter((kind) => kind === 'unarchive').length, 2);
    assert.equal(kinds.filter((kind) => kind === 'detach').length, 1);
    assert.ok(calls.every((call) => call[0] !== 'archive' || call[2] === true));

    console.log('purge.test.mjs: all assertions passed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

await main();