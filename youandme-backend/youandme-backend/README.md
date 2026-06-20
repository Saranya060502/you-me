# you & me — Backend

Simple Node.js + Hono backend. 5 endpoints. No queues, no AI, no complexity.

## Local setup

```bash
npm install
cp .env.example .env
# Fill in DATABASE_URL from Supabase
npm run dev
```

Test it:
```bash
curl http://localhost:3001/health
# {"ok":true,"service":"youandme"}
```

## Deploy to Render (free)

1. Push this folder to a GitHub repo
2. Go to render.com → New → Web Service
3. Connect your GitHub repo
4. Set environment variable: DATABASE_URL = your Supabase pooler URL
5. Deploy

Render will give you a URL like:
```
https://youandme-backend.onrender.com
```

Use that URL in your mobile app.

## API endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | /health | Health check |
| POST | /users | Create user |
| POST | /youtube/connect | Store YouTube subscriptions |
| GET | /matches | Get matches sorted by overlap |
| GET | /matches/:id | Full compatibility detail |
| POST | /conversations | Start a conversation |
| GET | /conversations | List conversations |
| GET | /conversations/:id/messages | Get messages |
| POST | /conversations/:id/messages | Send message |

All routes except POST /users require `x-user-id` header.
