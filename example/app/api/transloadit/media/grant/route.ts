import { GET as deliver } from '../route'

export const dynamic = 'force-dynamic'

// PDF.js omits cookies and rejects redirects. Exchange the guest's exact original selection
// for the final CDN URL using the same authorization and signing path as direct delivery.
export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get('action') !== 'original')
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } })
  const response = await deliver(request)
  const mediaUrl = response.headers.get('location')
  if (!mediaUrl || response.status !== 307) return response
  const expiresAt = Number(new URL(mediaUrl).searchParams.get('exp'))
  return Response.json(
    { mediaUrl, expiresAt: expiresAt > 0 ? expiresAt : undefined },
    {
      headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' },
    },
  )
}
