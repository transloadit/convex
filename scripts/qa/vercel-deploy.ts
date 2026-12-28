type Deployment = { id: number; environment: string; sha: string }
type DeploymentStatus = { id: number; state: string }

export type DeployOptions = {
  repository: string
  sha: string
  token: string
  hook: string
  fetcher?: typeof fetch
  pause?: () => Promise<void>
  attempts?: number
}

export const deployVercel = async ({
  repository,
  sha,
  token,
  hook,
  fetcher = fetch,
  pause = () => new Promise((resolve) => setTimeout(resolve, 5000)),
  // CI's outer eight-minute timeout bounds total time, including API retries. This attempt limit
  // ends normal polling earlier; slow requests deliberately remain subject to that hard timeout.
  attempts = 72,
}: DeployOptions) => {
  const root = 'https://api.github.com/repos/' + repository
  const headers = { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json' }
  const read = async <T>(path: string): Promise<T> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let response: Response
      try {
        response = await fetcher(root + path, { headers, signal: AbortSignal.timeout(15_000) })
        if (response.ok) return (await response.json()) as T
      } catch {
        // Transport errors can contain request details. Keep credentials and hook URLs out of CI logs.
        if (attempt === 2) throw new Error('GitHub deployment lookup failed after three attempts')
        await pause()
        continue
      }
      if ((response.status === 429 || response.status >= 500) && attempt < 2) {
        await pause()
        continue
      }
      throw new Error('GitHub deployment lookup failed: HTTP ' + response.status)
    }
    throw new Error('GitHub deployment lookup failed')
  }
  const assertCurrent = async () => {
    const head = await read<{ object: { sha: string } }>('/git/ref/heads/main')
    if (head.object.sha !== sha) {
      throw new Error('Production deployment superseded: main no longer points to ' + sha)
    }
  }
  const listDeployments = async () =>
    (await read<Deployment[]>('/deployments?sha=' + sha)).filter(
      (entry) => entry.sha === sha && entry.environment.toLowerCase() === 'production',
    )
  await assertCurrent()
  const readStatus = async (id: number) =>
    (await read<DeploymentStatus[]>('/deployments/' + id + '/statuses'))[0]
  // When the same commit is built again, Vercel adds a status to its earlier GitHub deployment
  // instead of creating a new one. Only a status that is not listed here can belong to our build.
  // A late status of an earlier build looks the same, but CI runs one production job at a time.
  const earlier = new Map<number, number | undefined>()
  for (const { id } of await listDeployments()) earlier.set(id, (await readStatus(id))?.id)
  // The existing deploy hook follows main. Refuse obsolete runs rather than silently verifying a
  // different revision. CI also cancels superseded runs; another push during polling fails promptly.
  await assertCurrent()
  const response = await fetcher(hook, {
    method: 'POST',
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {
    // Do not attach the original error: the hook URL itself is a deployment credential.
    throw new Error('Vercel deploy hook request failed')
  })
  if (!response.ok) throw new Error('Vercel deploy hook failed: HTTP ' + response.status)

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await assertCurrent()
    const deployments = await listDeployments()
    const created = deployments.filter((entry) => !earlier.has(entry.id))
    for (const { id } of created.length > 0 ? created : deployments) {
      const status = await readStatus(id)
      if (!status || status.id === earlier.get(id)) continue
      if (status.state === 'success') return id
      if (['failure', 'error'].includes(status.state)) {
        throw new Error('Vercel production deployment failed')
      }
    }
    await pause()
  }
  throw new Error('Timed out waiting for Vercel production deployment')
}
