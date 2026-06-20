import 'dotenv/config';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { serve } from '@hono/node-server';
import sql, { initDb } from './db.js';
import { fetchSubscriptions } from './youtube.js';

const app = new Hono();

app.use('*', logger());
app.use('*', cors({ origin: '*', allowHeaders: ['Content-Type', 'x-user-id'] }));

// ── Health ────────────────────────────────────────────────────────────────────

app.get('/health', (c) => c.json({ ok: true, service: 'youandme' }));

// ── Auth middleware ───────────────────────────────────────────────────────────

function requireUser(c: any): string | null {
  return c.req.header('x-user-id') ?? null;
}

// ── POST /users ───────────────────────────────────────────────────────────────
// Create a new user. Returns userId.

app.post('/users', async (c) => {
  const { name, age, city } = await c.req.json<{
    name: string; age: number; city: string;
  }>();

  if (!name || !age || !city) {
    return c.json({ error: 'name, age and city are required' }, 400);
  }

  const [user] = await sql`
    INSERT INTO users (name, age, city)
    VALUES (${name}, ${age}, ${city})
    RETURNING id
  `;

  return c.json({ userId: user!.id });
});

// ── POST /youtube/connect ─────────────────────────────────────────────────────
// Phone sends us the YouTube access token.
// We fetch subscriptions and store them, then compute matches.

app.post('/youtube/connect', async (c) => {
  const userId = requireUser(c);
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);

  const { accessToken } = await c.req.json<{ accessToken: string }>();
  if (!accessToken) return c.json({ error: 'accessToken required' }, 400);

  // Fetch subscriptions from YouTube
  let channels;
  try {
    channels = await fetchSubscriptions(accessToken);
  } catch (err: any) {
    return c.json({ error: err.message }, 400);
  }

  if (channels.length === 0) {
    return c.json({ error: 'No subscriptions found' }, 400);
  }

  // Delete old subscriptions and insert fresh ones
  await sql`DELETE FROM subscriptions WHERE user_id = ${userId}`;

  if (channels.length > 0) {
    await sql`
      INSERT INTO subscriptions ${sql(
        channels.map(ch => ({
          user_id:      userId,
          channel_id:   ch.id,
          channel_name: ch.name,
        }))
      )}
      ON CONFLICT (user_id, channel_id) DO NOTHING
    `;
  }

  return c.json({
    ok: true,
    channelCount: channels.length,
  });
});

// ── GET /matches ──────────────────────────────────────────────────────────────
// Returns other users sorted by subscription overlap %.
// Simple SQL: count shared channels / total unique channels.

app.get('/matches', async (c) => {
  const userId = requireUser(c);
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);

  // Check user has subscriptions
  const [countRow] = await sql`
    SELECT COUNT(*) as cnt FROM subscriptions WHERE user_id = ${userId}
  `;
  if (Number(countRow!.cnt) === 0) {
    return c.json({ error: 'Connect YouTube first' }, 400);
  }

  const matches = await sql`
    WITH my_subs AS (
      SELECT channel_id FROM subscriptions WHERE user_id = ${userId}
    ),
    other_users AS (
      SELECT DISTINCT user_id FROM subscriptions
      WHERE user_id != ${userId}
    ),
    overlap AS (
      SELECT
        s.user_id,
        COUNT(*) FILTER (WHERE s.channel_id IN (SELECT channel_id FROM my_subs)) AS shared,
        COUNT(*) AS their_total
      FROM subscriptions s
      JOIN other_users ou ON s.user_id = ou.user_id
      GROUP BY s.user_id
    ),
    my_total AS (
      SELECT COUNT(*) AS cnt FROM my_subs
    )
    SELECT
      u.id,
      u.name,
      u.age,
      u.city,
      o.shared::int AS shared_count,
      ROUND(
        (o.shared::float / NULLIF(o.their_total + (SELECT cnt FROM my_total) - o.shared, 0)) * 100
      )::int AS score
    FROM overlap o
    JOIN users u ON u.id = o.user_id
    WHERE o.shared > 0
    ORDER BY score DESC
    LIMIT 20
  `;

  return c.json({ matches });
});

// ── GET /matches/:targetId ────────────────────────────────────────────────────
// Full compatibility detail — shared channels by category breakdown.

app.get('/matches/:targetId', async (c) => {
  const userId   = requireUser(c);
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);
  const targetId = c.req.param('targetId');

  // Shared channels
  const shared = await sql`
    SELECT s1.channel_id, s1.channel_name
    FROM subscriptions s1
    JOIN subscriptions s2
      ON s1.channel_id = s2.channel_id
     AND s2.user_id = ${targetId}
    WHERE s1.user_id = ${userId}
    ORDER BY s1.channel_name
  `;

  // Their total + my total for score
  const [myCount]     = await sql`SELECT COUNT(*)::int AS cnt FROM subscriptions WHERE user_id = ${userId}`;
  const [theirCount]  = await sql`SELECT COUNT(*)::int AS cnt FROM subscriptions WHERE user_id = ${targetId}`;
  const [targetUser]  = await sql`SELECT id, name, age, city FROM users WHERE id = ${targetId}`;

  const sharedCount = shared.length;
  const totalUnique = Number(myCount!.cnt) + Number(theirCount!.cnt) - sharedCount;
  const score       = totalUnique > 0 ? Math.round((sharedCount / totalUnique) * 100) : 0;

  return c.json({
    user:          targetUser,
    score,
    sharedCount,
    sharedChannels: shared,
    myTotal:        myCount!.cnt,
    theirTotal:     theirCount!.cnt,
  });
});

// ── POST /conversations ───────────────────────────────────────────────────────
// Start a conversation between two users.

app.post('/conversations', async (c) => {
  const userId = requireUser(c);
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);

  const { targetId } = await c.req.json<{ targetId: string }>();

  // Sort IDs so (A,B) and (B,A) map to the same conversation
  const [a, b] = [userId, targetId].sort();

  const [existing] = await sql`
    SELECT id FROM conversations
    WHERE user_id_a = ${a!} AND user_id_b = ${b!}
  `;

  if (existing) return c.json({ conversationId: existing.id });

  const [conv] = await sql`
    INSERT INTO conversations (user_id_a, user_id_b)
    VALUES (${a!}, ${b!})
    RETURNING id
  `;

  return c.json({ conversationId: conv!.id });
});

// ── GET /conversations ────────────────────────────────────────────────────────
// All conversations for the current user.

app.get('/conversations', async (c) => {
  const userId = requireUser(c);
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);

  const rows = await sql`
    SELECT
      c.id,
      c.created_at,
      CASE WHEN c.user_id_a = ${userId} THEN c.user_id_b ELSE c.user_id_a END AS other_user_id,
      u.name, u.age, u.city,
      (SELECT text FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) AS last_message
    FROM conversations c
    JOIN users u ON u.id = CASE WHEN c.user_id_a = ${userId} THEN c.user_id_b ELSE c.user_id_a END
    WHERE c.user_id_a = ${userId} OR c.user_id_b = ${userId}
    ORDER BY c.created_at DESC
  `;

  return c.json({ conversations: rows });
});

// ── GET /conversations/:id/messages ──────────────────────────────────────────

app.get('/conversations/:id/messages', async (c) => {
  const userId = requireUser(c);
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);
  const convId = c.req.param('id');

  const rows = await sql`
    SELECT id, sender_id, text, created_at
    FROM messages
    WHERE conversation_id = ${convId}
    ORDER BY created_at ASC
  `;

  return c.json({ messages: rows });
});

// ── POST /conversations/:id/messages ─────────────────────────────────────────

app.post('/conversations/:id/messages', async (c) => {
  const userId = requireUser(c);
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);
  const convId = c.req.param('id');

  const { text } = await c.req.json<{ text: string }>();
  if (!text?.trim()) return c.json({ error: 'text required' }, 400);

  const [msg] = await sql`
    INSERT INTO messages (conversation_id, sender_id, text)
    VALUES (${convId}, ${userId}, ${text.trim()})
    RETURNING id, sender_id, text, created_at
  `;

  return c.json({ message: msg });
});

// ── Start ─────────────────────────────────────────────────────────────────────

const port = Number(process.env.PORT ?? 3001);

await initDb();

serve({ fetch: app.fetch, port }, () => {
  console.log(`✓ you & me backend running on port ${port}`);
});
