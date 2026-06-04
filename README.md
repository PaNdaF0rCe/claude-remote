# Claude Remote Controller

Control Claude Code on your laptop from your phone.

## Quick Start

### 1. Database (Supabase)
- Create a project at supabase.com
- Go to SQL Editor → run `database/schema.sql`
- Copy your **Project URL** and **anon/public key** from Project Settings → API

### 2. Backend (your laptop)
```bash
cd backend
cp .env.example .env
# Edit .env with your SUPABASE_URL and SUPABASE_SERVICE_KEY
npm install
node server.js
```

Expose via tunnel:
```bash
# Option A: Cloudflare (free, no account needed)
cloudflared tunnel --url http://localhost:3001

# Option B: ngrok
ngrok http 3001
```

Copy the public HTTPS URL.

### 3. Frontend (phone)
Open the Vercel deployment URL on your phone.  
On first load, enter:
- **Backend URL** — the tunnel URL from above
- **Supabase URL** — your project URL
- **Supabase Anon Key** — your public anon key

Settings are saved in localStorage — you only set them once.

## Deploy Frontend to Vercel

```bash
cd frontend
npm install
npx vercel --prod
```

Or connect the GitHub repo in the Vercel dashboard (set root directory to `frontend`).

## How It Works

```
Phone browser → Vercel frontend
                     ↕ REST (send prompts, get sessions)
             Cloudflare Tunnel → Laptop backend (Node.js)
                                       ↕ spawns
                                  claude --print -p "..."
                                       ↕ streams output
                             Supabase (tasks table)
                                       ↕ realtime
Phone browser ← Supabase realtime subscription
```
