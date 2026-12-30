// Retired voting endpoint. Voting was permanently removed from Swarm Finder
// (28 December 2026). Returns a documented HTTP 410 Gone compatibility response.
// Does not delete any existing remotely stored data.

import { RETIRED_VOTE_RESPONSE } from '../lib/retired-vote.mjs';

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.statusCode = 410;
  return res.end(JSON.stringify(RETIRED_VOTE_RESPONSE));
}
