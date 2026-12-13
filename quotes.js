import { json } from '../../lib/http.js';

export async function onRequestGet({ env }) {
  const v = await env.KV.get('quotes', 'json');
  return json(v || { updated: 0, quotes: {} });
}
