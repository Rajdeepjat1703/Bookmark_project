## Smart Bookmark

Smart Bookmark is a minimal bookmark manager built with:

- Next.js App Router
- Supabase (Auth, Database, Realtime)
- Tailwind CSS (v4, via the `@tailwindcss/postcss` preset)

**Features**

- **Google-only auth**: users sign up / log in with Google using Supabase Auth (no email/password UI).
- **Per-user privacy**: bookmarks are stored in a `bookmarks` table with Row Level Security so users only see their own data.
- **Realtime updates**: when a bookmark is added or deleted in one tab, all other open tabs update without a refresh.
- **Basic CRUD**: add (title + URL) and delete bookmarks with a clean UI.

---

## Getting started locally

### 1. Install dependencies

npm install### 2. Create a Supabase project

1. Go to the Supabase dashboard and create a new project.
2. In **Authentication → URL Configuration**:
   - **Site URL**: `http://localhost:3000`
   - Add `http://localhost:3000` to allowed redirect URLs if needed.
3. In **Authentication → Providers → Google**:
   - Enable **Google**.
   - From Google Cloud Console, create an OAuth 2.0 **Web application** client.
   - Add this redirect URI in Google Cloud (copy from Supabase):
     - `https://<YOUR_PROJECT_REF>.supabase.co/auth/v1/callback`
   - Copy the **Client ID** and **Client Secret** into Supabase’s Google provider settings.

### 3. Environment variables

Create a `.env.local` file in the project root:

NEXT_PUBLIC_SUPABASE_URL=https://<YOUR_PROJECT_REF>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<YOUR_SUPABASE_ANON_PUBLIC_KEY>These values are in **Supabase → Project Settings → API**.

### 4. Database schema + RLS

In Supabase, open the **SQL Editor** and run the contents of `supabase-schema.sql` from this repo.

This will:

- Create `public.bookmarks`:

  - `id` (uuid, primary key, `gen_random_uuid()`)
  - `user_id` (uuid, default `auth.uid()`)
  - `title` (text, required)
  - `url` (text, required)
  - `created_at` (timestamptz, default `now()`)

- Add an index on `(user_id, created_at desc)` for faster lookups.
- Enable Row Level Security and policies so:
  - Users can **select** only their own rows (`auth.uid() = user_id`).
  - Users can **insert** rows only for themselves.
  - Users can **delete** their own rows.

### 5. Enable Realtime

In Supabase dashboard:

1. Go to **Database → Replication → Realtime**.
2. Enable Realtime for the `bookmarks` table.

### 6. Run the dev server

npm run devOpen `http://localhost:3000`:

- Click **Continue with Google** to sign in.
- Add bookmarks (title + URL).
- Open a second tab/window with the same URL and account to see **realtime** add/delete updates.

---

## How it works

### Auth (Google only)

- The app uses `@supabase/supabase-js` + `@supabase/ssr` to create a browser Supabase client (`lib/supabaseClient.ts`).
- Sign-in uses:

 
  supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: `${window.location.origin}/`,
      queryParams: { prompt: "select_account" }, // always show account chooser
    },
  });
  - There is **no email/password form**; only Google OAuth is exposed.
- On mount, the app:

  - Calls `supabase.auth.getUser()` to check if a user is already logged in.
  - Subscribes to `supabase.auth.onAuthStateChange` to react to sign-in/sign-out.
  - When a user is present, it loads bookmarks and sets up a Realtime subscription.
  - Sign-out calls `supabase.auth.signOut()` and clears bookmarks/UI state.

### Per-user bookmarks and privacy

- `bookmarks` table includes `user_id`.
- RLS policies ensure:

  - Users can only **select** rows where `user_id = auth.uid()`.
  - Users can only **insert** rows where `user_id = auth.uid()`.
  - Users can only **delete** rows they own.

- On the client, the query is simple:

 
  supabase
    .from("bookmarks")
    .select("id, title, url, created_at, user_id")
    .order("created_at", { ascending: false });
    and Supabase enforces the RLS rules.

### Realtime behaviour

- The client subscribes to Postgres changes:

 
  supabase
    .channel("bookmarks-realtime")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "bookmarks" },
      (payload) => { /* update state */ }
    )
    .subscribe();
  - Because Realtime uses a privileged role, the handler additionally **filters events in memory**:

  - If `payload.new.user_id` or `payload.old.user_id` doesn’t match the current user’s ID, it’s ignored.

- Events handled:

  - `INSERT` → prepend the new bookmark (if not already present).
  - `UPDATE` → replace the matching bookmark.
  - `DELETE` → remove the deleted bookmark from state.

### Optimistic UI for speed

To make the app feel snappy:

- **Add bookmark**:

  - The app inserts via SQL and immediately updates local state with the returned row.
  - When the Realtime insert event arrives, a duplicate check avoids double-inserting.

- **Delete bookmark**:

  - The bookmark is removed from state immediately (“optimistic delete”).
  - If the delete fails on the server, the app reloads bookmarks from Supabase to resync.

---

## Deployment on Vercel

### 1. Push to GitHub

- Create a **public GitHub repo**.
- Commit all files from this project (excluding `.env.local`).
- Push to GitHub.

### 2. Create a Vercel project

1. In Vercel, click **Add New → Project** and import your GitHub repo.
2. If your Next.js app is in a subfolder (e.g. `smart-bookmark/`), set that as the **Root Directory**.
3. Default settings:

   - Framework: **Next.js**
   - Build command: `npm run build`
   - Output directory: `.next`

### 3. Configure environment variables (Vercel)

In your Vercel project → **Settings → Environment Variables**, add:

- `NEXT_PUBLIC_SUPABASE_URL` → same as local.
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` → same as local.

Save and trigger a redeploy if Vercel doesn’t redeploy automatically.

### 4. Supabase production redirects

In Supabase:

- **Authentication → URL Configuration**
  - Set **Site URL** to your Vercel URL, e.g. `https://your-app.vercel.app`.
  - Add the same URL to allowed redirect URLs if needed.

In Google Cloud Console:

- For your OAuth client, keep this redirect URI:

 
  https://<YOUR_PROJECT_REF>.supabase.co/auth/v1/callback
    (You do **not** include query parameters like `?flowName=...`.)

### 5. Test the live deployment

- Visit your Vercel URL in an incognito window.
- Sign in with Google (you should see the account chooser).
- Add/delete bookmarks.
- Open another tab with the same user and confirm realtime updates.

---

## Problems I ran into and how I solved them

1. **Google OAuth redirect / invalid_client errors**

   - **Problem**: Google returned `invalid_client` or “redirect URI mismatch”.
   - **Solution**: Used the exact callback `https://<PROJECT_REF>.supabase.co/auth/v1/callback` in Google Cloud and in Supabase docs (without query params). After saving and waiting a couple minutes, login worked.

2. **No consent screen after sign-out**

   - **Problem**: After signing out, clicking “Sign in with Google” would silently log back into the same Google account.
   - **Cause**: The browser was still logged into Google, and the OAuth call wasn’t forcing the account chooser.
   - **Solution**: Added `queryParams: { prompt: "select_account" }` in `signInWithOAuth` so Google always shows the account selection screen.

3. **Realtime not obviously “fast” enough**

   - **Problem**: UI felt slow because it waited for Realtime events before updating the list.
   - **Solution**: Implemented **optimistic updates**:
     - On insert, immediately insert the returned row into state (and ignore duplicate when the realtime event arrives).
     - On delete, remove from state first, then call `delete`; on error, reload from Supabase.

4. **Ensuring per-user privacy with Realtime**

   - **Problem**: Realtime uses a privileged role, so RLS doesn’t automatically filter events.
   - **Solution**: In the Realtime event handler, ignore any rows whose `user_id` does not match the current user ID; still rely on RLS for all normal queries.

---

## Scripts

- `npm run dev` – start the Next.js dev server.
- `npm run build` – create a production build.
- `npm start` – start the production server (used by Vercel).
- `npm run lint` – run ESLint.

---
