// Semua request lewat /api/* — diteruskan ke backend oleh route handler
// di src/app/api/[...path]/route.js (alamat backend dari env BACKEND_URL).
// Backend membalas error sebagai { error: { code, message } }.
import { fetchApiAction, postApiAction } from '@/app/actions/api'

async function request(path, init) {
  // Jika metode POST (atau ada body), gunakan Server Action POST
  if (init?.method === 'POST') {
    const res = await postApiAction(path, JSON.parse(init.body || '{}'))
    if (res.error) throw new Error(res.error)
    return res.data
  }

  // Default GET melalui Server Action
  const res = await fetchApiAction(path)
  if (res.error) throw new Error(res.error)
  return res.data
}

export const apiGet = (path, init) => request(path, init)

export const apiPost = (path, body, init) =>
  request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...init,
  })
