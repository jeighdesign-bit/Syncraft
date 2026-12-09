import { NextResponse } from 'next/server'
// The client you created from the Server-Side Auth instructions
import { createClient } from '@/utils/supabase/server'
import { canRetrySessionCheck, getSignInDestination } from '@/lib/authNavigation.mjs'

function classifyExchangeError(error) {
  const message = String(error?.message || '').toLowerCase()
  if (message.includes('code verifier') || message.includes('pkce')) return 'pkce-verifier-missing'
  if (message.includes('expired') || message.includes('invalid grant')) return 'code-expired'
  if (canRetrySessionCheck(error) || message.includes('fetch') || message.includes('network')) return 'auth-network-error'
  return error?.code || 'exchange-failed'
}

function redirectToSignInError(destination, reason) {
  const login = new URL('/', destination.origin)
  login.searchParams.set('error', 'auth-failed')
  login.searchParams.set('reason', reason)
  login.searchParams.set('next', destination.pathname + destination.search + destination.hash)
  return NextResponse.redirect(login)
}

export async function GET(request) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get('code')
  const flowId = searchParams.get('sb_flow_id')
  const providerError = searchParams.get('error')
  const providerErrorDescription = searchParams.get('error_description')
  const destination = getSignInDestination(origin, searchParams.get('next'))

  if (code) {
    const supabase = await createClient()
    const { data, error } = await supabase.auth.exchangeCodeForSession(
      code,
      flowId ? { flowId } : undefined
    )
    if (!error) {
      const createdAt = Date.parse(data?.user?.created_at || '')
      const lastSignInAt = Date.parse(data?.user?.last_sign_in_at || '')
      const isNewUser = Number.isFinite(createdAt)
        && Number.isFinite(lastSignInAt)
        && Math.abs(lastSignInAt - createdAt) <= 10_000
      const authEvent = isNewUser ? 'sign_up' : 'login'

      destination.searchParams.set('auth_event', authEvent)
      return NextResponse.redirect(destination.href)
    }

    // Never include the OAuth code in logs. The error code/message is safe and
    // essential for distinguishing a missing PKCE verifier from provider or
    // redirect configuration failures during local development.
    console.error('[Auth Callback] Session exchange failed:', {
      code: error?.code || 'exchange_failed',
      message: error?.message || 'Unknown exchange error',
      origin,
    })
    const reason = classifyExchangeError(error)
    return redirectToSignInError(destination, reason)
  }

  if (providerError || providerErrorDescription) {
    console.error('[Auth Callback] OAuth provider returned an error:', {
      error: providerError || 'provider_error',
      description: providerErrorDescription || 'No description',
      origin,
    })
    const reason = providerError || 'provider-error'
    return redirectToSignInError(destination, reason)
  }

  console.error('[Auth Callback] Missing authorization code:', { origin })
  return redirectToSignInError(destination, 'missing-code')
}
