import test from 'node:test'
import assert from 'node:assert/strict'
import { syncFork } from './fork-sync.mjs'

const repository = 'Noob-Tim/antumi'
const prefix = `/repos/${repository}`
function missing(status = 404) {
  return Object.assign(new Error(`HTTP ${status}`), { status })
}

function fixture(overrides = {}) {
  const calls = []
  let merged = false
  const api = async (method, path, body) => {
    calls.push({ method, path, body })
    const key = `${method} ${path}`
    if (key in overrides) {
      const value = overrides[key]
      if (value instanceof Error) throw value
      return typeof value === 'function' ? value(body) : value
    }
    if (path === `${prefix}/branches/main`) return { commit: { sha: merged ? 'merged-commit' : 'fork-commit' } }
    if (path === `${prefix}/merge-upstream`) { merged = true; return {} }
    if (path === '/repos/flyhero/antumi/releases/latest') return { tag_name: 'v0.22.3' }
    if (path.endsWith('/releases/tags/v0.22.3')) throw missing()
    if (path === '/repos/flyhero/antumi/git/ref/tags/v0.22.3') return { object: { type: 'tag', sha: 'annotated-tag' } }
    if (path === '/repos/flyhero/antumi/git/tags/annotated-tag') return { object: { type: 'commit', sha: 'release-commit' } }
    if (path === `${prefix}/git/ref/tags/v0.22.3`) throw missing()
    if (path.endsWith('/git/refs') && method === 'POST') return body
    if (path.endsWith('/release.yml/runs?per_page=100')) return { workflow_runs: [] }
    if (path.endsWith('/dispatches')) return null
    throw new Error(`Unexpected API call: ${key}`)
  }
  return { api, calls }
}

test('merges without forcing main, builds the merged commit and releases the immutable upstream tag', async () => {
  const f = fixture()
  const result = await syncFork({ ...f, repository })
  assert.equal(result.updated, true)
  assert.equal(result.release, 'dispatched')
  assert.deepEqual(f.calls.find(c => c.path.endsWith('/merge-upstream')).body, { branch: 'main' })
  assert.deepEqual(f.calls.find(c => c.path.endsWith('/fork-build.yml/dispatches')).body, {
    ref: 'main', inputs: { ref: 'merged-commit' },
  })
  assert.deepEqual(f.calls.find(c => c.path.endsWith('/git/refs')).body, {
    ref: 'refs/tags/v0.22.3', sha: 'release-commit',
  })
  assert.equal(f.calls.some(c => c.method === 'PATCH'), false)
})

test('a merge conflict stops before dispatching, tagging or releasing', async () => {
  const f = fixture({ [`POST ${prefix}/merge-upstream`]: missing(409) })
  await assert.rejects(syncFork({ ...f, repository }), { status: 409 })
  assert.equal(f.calls.filter(c => c.method === 'POST').length, 1)
})

test('unchanged main and an already published release are a no-op', async () => {
  const f = fixture({
    [`GET ${prefix}/branches/main`]: { commit: { sha: 'same-commit' } },
    [`GET ${prefix}/releases/tags/v0.22.3`]: { draft: false },
  })
  const result = await syncFork({ ...f, repository })
  assert.equal(result.updated, false)
  assert.equal(result.release, 'already-published')
  assert.equal(f.calls.some(c => c.path.endsWith('/dispatches') || c.path.endsWith('/git/refs')), false)
})

test('refuses to move an existing release tag to a different commit', async () => {
  const f = fixture({
    [`GET ${prefix}/git/ref/tags/v0.22.3`]: { object: { type: 'commit', sha: 'user-release' } },
  })
  await assert.rejects(syncFork({ ...f, repository }), /refusing to replace/)
  assert.equal(f.calls.some(c => c.path.endsWith('/release.yml/dispatches')), false)
})

test('does not queue another release while one is active', async () => {
  const f = fixture({
    [`GET ${prefix}/actions/workflows/release.yml/runs?per_page=100`]: { workflow_runs: [{ status: 'queued' }] },
  })
  const result = await syncFork({ ...f, repository })
  assert.equal(result.release, 'build-already-running')
  assert.equal(f.calls.some(c => c.path.endsWith('/release.yml/dispatches')), false)
})

test('does not treat authorization or network failures as a missing release', async () => {
  const f = fixture({ [`GET ${prefix}/releases/tags/v0.22.3`]: missing(403) })
  await assert.rejects(syncFork({ ...f, repository }), { status: 403 })
  assert.equal(f.calls.some(c => c.path.endsWith('/git/refs')), false)
})

test('excludes mobile and prerelease tags from automatic desktop releases', async () => {
  for (const release of [{ tag_name: 'mobile-v1.0.0' }, { tag_name: 'v1.0.0', prerelease: true }]) {
    const f = fixture({ 'GET /repos/flyhero/antumi/releases/latest': release })
    const result = await syncFork({ ...f, repository })
    assert.equal(result.release, 'none')
    assert.equal(f.calls.some(c => c.path.endsWith('/git/refs')), false)
  }
})

test('a custom token relies on the push event instead of building twice', async () => {
  const f = fixture({ [`GET ${prefix}/releases/tags/v0.22.3`]: { draft: false } })
  await syncFork({ ...f, repository, customToken: true })
  assert.equal(f.calls.some(c => c.path.endsWith('/fork-build.yml/dispatches')), false)
})

test('a new tag created by a custom token triggers its release without a duplicate dispatch', async () => {
  const f = fixture()
  const result = await syncFork({ ...f, repository, customToken: true })
  assert.equal(result.release, 'triggered-by-tag')
  assert.equal(f.calls.some(c => c.path.endsWith('/release.yml/dispatches')), false)
})
