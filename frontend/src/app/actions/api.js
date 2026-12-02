'use server'

const BACKEND = (process.env.BACKEND_URL || 'http://backend:8080').replace(/\/$/, '')

export async function fetchApiAction(path) {
  try {
    const res = await fetch(`${BACKEND}/api${path}`, {
      method: 'GET',
      cache: 'no-store',
    })
    
    if (!res.ok) {
      let message = `API ${path} gagal: ${res.status}`
      try {
        const body = await res.json()
        if (body?.error?.message) message = body.error.message
      } catch {}
      return { data: null, error: message }
    }

    const data = await res.json()
    return { data, error: '' }
  } catch (err) {
    return { data: null, error: err.message || 'Gagal terhubung ke backend' }
  }
}

export async function postApiAction(path, bodyPayload) {
  try {
    const res = await fetch(`${BACKEND}/api${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyPayload),
      cache: 'no-store',
    })

    if (!res.ok) {
      let message = `API ${path} gagal: ${res.status}`
      try {
        const body = await res.json()
        if (body?.error?.message) message = body.error.message
      } catch {}
      return { data: null, error: message }
    }

    const data = await res.json()
    return { data, error: '' }
  } catch (err) {
    return { data: null, error: err.message || 'Gagal terhubung ke backend' }
  }
}
