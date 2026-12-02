import { NextResponse } from 'next/server'
import {
  ADMIN_SECURITY_HEADERS,
  SESSION_COOKIE_NAME,
  sanitizeNextPath,
} from '@/lib/adminAuth'

function applySecurityHeaders(response) {
  for (const [key, value] of Object.entries(ADMIN_SECURITY_HEADERS)) {
    response.headers.set(key, value)
  }
  return response
}

export function proxy(request) {
  const { pathname, search } = request.nextUrl

  if (pathname === '/admin/login' || pathname.startsWith('/api/admin/auth/')) {
    return applySecurityHeaders(NextResponse.next())
  }

  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value

  if (pathname.startsWith('/api/admin/')) {
    if (!token) {
      return applySecurityHeaders(
        NextResponse.json(
          {
            error: {
              code: 'UNAUTHORIZED',
              message: 'Akses ditolak. Silakan login sebagai admin terlebih dahulu.',
            },
          },
          { status: 401 },
        ),
      )
    }
    return applySecurityHeaders(NextResponse.next())
  }

  if (!token) {
    const loginUrl = new URL('/admin/login', request.url)
    loginUrl.searchParams.set('next', sanitizeNextPath(`${pathname}${search}`))
    const res = NextResponse.redirect(loginUrl)
    return applySecurityHeaders(res)
  }

  return applySecurityHeaders(NextResponse.next())
}

export const config = {
  matcher: ['/admin/:path*', '/api/admin/:path*'],
}
