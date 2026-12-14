import { json } from '../../lib/http.js';

export async function onRequestGet({ data }) {
  return json({ email: data.email, isOwner: !!data.isOwner });
}
