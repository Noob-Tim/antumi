import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const activeStates = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending'])

async function optional(api, path) {
  try {
    return await api('GET', path)
  } catch (error) {
    if (error.status === 404) return null
    throw error
  }
}

async function commitOf(api, repository, object) {
  for (let depth = 0; object.type === 'tag' && depth < 10; depth++) {
    object = (await api('GET', `/repos/${repository}/git/tags/${object.sha}`)).object
  }
  if (object.type !== 'commit') throw new Error('The release tag must resolve to a commit')
  return object.sha
}

export async function syncFork({ api, repository, upstream = 'flyhero/antumi', customToken = false }) {
  if (repository !== 'Noob-Tim/antumi') throw new Error('This automation is configured for Noob-Tim/antumi only')
  const prefix = `/repos/${repository}`
  const before = (await api('GET', `${prefix}/branches/main`)).commit.sha

  // GitHub merges upstream into main; conflicts fail without resetting the fork's commits.
  await api('POST', `${prefix}/merge-upstream`, { branch: 'main' })
  const after = (await api('GET', `${prefix}/branches/main`)).commit.sha
  const result = { before, after, updated: before !== after, build: false, release: 'none' }

  // A GITHUB_TOKEN write does not trigger push workflows; dispatch this build explicitly.
  if (result.updated && !customToken) {
    await api('POST', `${prefix}/actions/workflows/fork-build.yml/dispatches`, {
      ref: 'main', inputs: { ref: after },
    })
    result.build = true
  }

  const latest = await optional(api, `/repos/${upstream}/releases/latest`)
  if (!latest || latest.draft || latest.prerelease || !/^v\d+\.\d+\.\d+$/.test(latest.tag_name)) return result
  const tag = latest.tag_name
  result.tag = tag
  const release = await optional(api, `${prefix}/releases/tags/${encodeURIComponent(tag)}`)
  if (release && !release.draft) {
    result.release = 'already-published'
    return result
  }

  const upstreamRef = await api('GET', `/repos/${upstream}/git/ref/tags/${encodeURIComponent(tag)}`)
  const commit = await commitOf(api, upstream, upstreamRef.object)
  const ownRef = await optional(api, `${prefix}/git/ref/tags/${encodeURIComponent(tag)}`)
  if (ownRef) {
    const ownCommit = await commitOf(api, repository, ownRef.object)
    if (ownCommit !== commit) throw new Error(`${tag} already points to a different commit; refusing to replace it`)
  } else {
    await api('POST', `${prefix}/git/refs`, { ref: `refs/tags/${tag}`, sha: commit })
    if (customToken) {
      result.release = 'triggered-by-tag'
      return result
    }
  }

  const runs = await api('GET', `${prefix}/actions/workflows/release.yml/runs?per_page=100`)
  if (runs.workflow_runs.some(run => activeStates.has(run.status))) {
    result.release = 'build-already-running'
    return result
  }
  await api('POST', `${prefix}/actions/workflows/release.yml/dispatches`, {
    ref: 'main', inputs: { tag },
  })
  result.release = 'dispatched'
  return result
}

function apiClient(token, baseUrl) {
  return async (method, path, body) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) {
      const message = await response.text()
      const error = new Error(`${method} ${path}: ${response.status} ${message}`)
      error.status = response.status
      throw error
    }
    return response.status === 204 ? null : response.json()
  }
}

async function main() {
  if (!process.env.GH_TOKEN) throw new Error('GH_TOKEN is required')
  const result = await syncFork({
    api: apiClient(process.env.GH_TOKEN, process.env.GITHUB_API_URL || 'https://api.github.com'),
    repository: process.env.GITHUB_REPOSITORY,
    customToken: process.env.CUSTOM_SYNC_TOKEN === 'true',
  })
  console.log(JSON.stringify(result, null, 2))
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
      '## Upstream sync',
      `- main: ${result.updated ? 'updated' : 'already up to date'}`,
      `- commit: \`${result.after}\``,
      `- main build: ${result.build ? 'dispatched' : result.updated ? 'triggered by push' : 'not needed'}`,
      `- upstream release: ${result.tag || 'none'} (${result.release})`,
      '',
    ].join('\n'))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message)
    console.error('Conflicts are never overwritten. If GitHub refuses changes to workflow files, configure UPSTREAM_SYNC_TOKEN with Contents, Workflows and Actions write access for this fork only.')
    process.exitCode = 1
  })
}
