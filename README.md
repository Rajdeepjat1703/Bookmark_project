## Smart Bookmark

Smart Bookmark is a minimal bookmark manager built with:

- Next.js App Router
- Supabase (Auth, Database, Realtime)
- Tailwind CSS (v4, via the new `@tailwindcss/postcss` preset)

**Features**

- **Google-only auth**: users can sign up / log in via Google using Supabase Auth (no email/password UI).
- **Per-user privacy**: bookmarks are stored in a `bookmarks` table with Row Level Security so users only see their own data.
- **Realtime updates**: when a bookmark is added or deleted in one tab, all other open tabs update without a refresh.
- **Basic CRUD**: add (title + URL) and delete bookmarks.

---

## Getting started locally

1. **Install dependencies**

```bash
npm install
```

2. **Create a Supabase project**

- Go to the Supabase dashboard and create a new project.
- In **Authentication → Providers → Google**, enable Google and configure the OAuth credentials (use your local dev URL and Vercel URL as redirect URIs).

3. **Create env file**

Create a `.env.local` file in the project root:

```bash
NEXT_PUBLIC_SUPABASE_URL=your_supabase_url
NEXT_PUBLIC_SUPABASE_ANON_KEY=your_supabase_anon_key
```

4. **Create the database schema + policies**

From the Supabase SQL editor, run the contents of `supabase-schema.sql`. This will:

- Create a `bookmarks` table with:
  - `id` (uuid primary key, `gen_random_uuid()`)
  - `user_id` (uuid, default `auth.uid()`)
  - `title` (text)
  - `url` (text)
  - `created_at` (timestamptz)
- Enable RLS and add policies so that:
  - Users can **select** only rows where `auth.uid() = user_id`
  - Users can **insert** rows only for themselves
  - Users can **delete** their own rows

5. **Enable Realtime on the table**

- In the Supabase dashboard, go to **Database → Replication → Realtime**.
- Enable Realtime for the `bookmarks` table.

6. **Run the dev server**

```bash
npm run dev
```

Open `http://localhost:3000` and you should be able to:

- Sign in with Google.
- Add bookmarks (URL + title).
- See them only under the current signed-in account.
- Open another tab/window, log in with the same account, and watch changes show up in realtime.

---

## How it works

### Auth (Google only)

- The app uses the Supabase JS client (`@supabase/supabase-js`) and `@supabase/ssr` for the browser client.
- Google OAuth is implemented via `supabase.auth.signInWithOAuth({ provider: "google" })`.
- There is **no email/password UI**. If the user is not logged in, `app/page.tsx` renders a simple “Continue with Google” screen.
- Once logged in, the app:
  - Stores the current `user` in React state.
  - Listens to `onAuthStateChange` to react to sign in / sign out events.

### Per-user bookmarks + privacy

- The `bookmarks` table stores a `user_id` column and RLS policies ensure each user can only read/write their own rows.
- On the client, queries are as simple as:

  - `supabase.from("bookmarks").select(...).order("created_at", { ascending: false })`

  and Supabase enforces the row ownership based on `auth.uid()` behind the scenes.

### Realtime

- The client subscribes to Supabase Realtime using:

  - `supabase.channel("bookmarks-realtime").on("postgres_changes", { event: "*", schema: "public", table: "bookmarks" }, ...)`

- Since Realtime uses a privileged role at the DB layer, the handler additionally **filters on `user_id === currentUser.id`** before mutating local state.
- Local state is updated for:
  - `INSERT` → prepend new bookmark.
  - `UPDATE` → replace the matching bookmark.
  - `DELETE` → remove the deleted bookmark.

---

## Deployment on Vercel

1. **Push to GitHub**

- Create a new public GitHub repository.
- Commit all files from this project (excluding `.env.local`).
- Push to GitHub.

2. **Create a new Vercel project**

- Import the GitHub repo into Vercel.
- Framework should auto-detect as **Next.js**.

3. **Configure environment variables**

In the Vercel project settings, add the same environment variables you used locally:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`

Redeploy if necessary after saving env vars.

4. **Update Supabase redirect URIs**

- In Supabase → **Authentication → Providers → Google**, add your production Vercel URL (e.g. `https://your-app.vercel.app`) as an allowed redirect URL.

5. **Test**

- Visit the live Vercel URL.
- Sign in with a Google account.
- Create bookmarks and verify:
  - They’re private to this account.
  - Realtime updates work across multiple tabs/windows.

---

## Problems I ran into and how I solved them

1. **Keeping Supabase client stable in a Next.js App Router page**

- **Problem**: Creating the Supabase client directly in the component body can cause it to be re-created on every render, which leads to duplicate Realtime subscriptions and auth listeners.
- **Solution**: The client is created with `useState(() => createSupabaseBrowserClient())` so the instance is stable for the component lifetime, and subscriptions are cleaned up in `useEffect` cleanup.

2. **Making Realtime respect per-user privacy**

- **Problem**: Supabase Realtime uses a privileged role at the database level, so RLS is not automatically enforced on the broadcasted changes.
- **Solution**: The Realtime handler filters incoming events by `user_id === currentUser.id` before mutating local state. On top of that, RLS is still enforced for the actual queries the client performs.

3. **Avoiding email/password while still having robust auth flow**

- **Problem**: Requirement was “Google only” with no email/password, but Supabase’s default docs often show multiple provider options.
- **Solution**: The UI exposes only a single “Continue with Google” path and does not render any username/password forms. All auth flows are handled via `signInWithOAuth` and `onAuthStateChange`.

4. **Ensuring the realtime list stays in sync without double-inserting**

- **Problem**: After inserting a bookmark, both an optimistic update and a Realtime event can try to insert the same row.
- **Solution**: The UI relies on the Realtime insert event to add the row and checks (`some(b => b.id === newRow.id)`) before inserting, which avoids duplicates when events arrive slightly later.

---

## Scripts

- `npm run dev` – start the Next.js dev server.
- `npm run build` – create an optimized production build.
- `npm start` – start the production server (used by Vercel).
- `npm run lint` – run ESLint.

