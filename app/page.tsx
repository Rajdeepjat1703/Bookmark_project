"use client";

import type {
  User,
  RealtimeChannel,
  PostgrestSingleResponse,
} from "@supabase/supabase-js";
import { useEffect, useRef, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabaseClient";

type Bookmark = {
  id: string;
  title: string;
  url: string;
  created_at: string;
  user_id: string;
};

export default function Home() {
  const [supabase] = useState(() => createSupabaseBrowserClient());
  const [user, setUser] = useState<User | null>(null);
  const [loadingUser, setLoadingUser] = useState(true);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const channelRef = useRef<RealtimeChannel | null>(null);

  useEffect(() => {
    const init = async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (user) {
        setUser(user);
        await loadBookmarks(user);
        setupRealtime(user);
      }

      setLoadingUser(false);
    };

    void init();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(
      (_event: string, session: { user: User | null } | null) => {
        const nextUser = session?.user ?? null;
        setUser(nextUser);
        setError(null);

        if (nextUser) {
          void loadBookmarks(nextUser);
          setupRealtime(nextUser);
        } else {
          setBookmarks([]);
          teardownRealtime();
        }
      }
    );

    return () => {
      subscription.unsubscribe();
      teardownRealtime();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setupRealtime = (currentUser: User) => {
    if (channelRef.current) {
      supabase.removeChannel(channelRef.current);
      channelRef.current = null;
    }

    // Cast to any here to avoid tight coupling to Realtime TypeScript
    // overloads while still using the correct runtime API.
    const channel = (supabase as any)
      .channel("bookmarks-realtime")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "bookmarks" },
        (payload: {
          eventType: "INSERT" | "UPDATE" | "DELETE";
          new: Bookmark | null;
          old: Bookmark | null;
        }) => {
          const newRow = payload.new;
          const oldRow = payload.old;

          // Only react to the current user's rows (RLS is enforced on queries,
          // but realtime uses a privileged role).
          if (newRow && newRow.user_id !== currentUser.id) return;
          if (oldRow && oldRow.user_id !== currentUser.id) return;

          setBookmarks((prev) => {
            if (payload.eventType === "INSERT" && newRow) {
              const exists = prev.some((b) => b.id === newRow.id);
              if (exists) return prev;
              return [newRow, ...prev];
            }

            if (payload.eventType === "UPDATE" && newRow) {
              return prev.map((b) => (b.id === newRow.id ? newRow : b));
            }

            if (payload.eventType === "DELETE" && oldRow) {
              return prev.filter((b) => b.id !== oldRow.id);
            }

            return prev;
          });
        }
      )
      .subscribe((status: string) => {
        if (status === "SUBSCRIBED") {
          setRealtimeConnected(true);
        }
      });

    channelRef.current = channel;
  };

  const teardownRealtime = () => {
    if (channelRef.current) {
      supabase.removeChannel(channelRef.current);
      channelRef.current = null;
    }
    setRealtimeConnected(false);
  };

  const loadBookmarks = async (currentUser: User) => {
    const { data, error }: PostgrestSingleResponse<Bookmark[]> = await supabase
      .from("bookmarks")
      .select("id, title, url, created_at, user_id")
      .order("created_at", { ascending: false });

    if (error) {
      console.error(error);
      setError("Failed to load bookmarks");
      return;
    }

    // Extra safety: only keep current user's rows.
    const own = (data ?? []).filter(
      (b: Bookmark) => b.user_id === currentUser.id
    );
    setBookmarks(own);
  };

  const handleSignIn = async () => {
    setError(null);
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo:
          typeof window !== "undefined"
            ? `${window.location.origin}/`
            : undefined,
        queryParams: {
          prompt: "select_account",
        },
      },
    });

    if (error) {
      console.error(error);
      setError("Google sign-in failed. Please try again.");
    }
  };

  const handleSignOut = async () => {
    setError(null);
    const { error } = await supabase.auth.signOut();
    if (error) {
      console.error(error);
      setError("Sign out failed. Please try again.");
    }
  };

  const normaliseUrl = (raw: string) => {
    if (!raw.trim()) return "";
    if (/^https?:\/\//i.test(raw)) return raw.trim();
    return `https://${raw.trim()}`;
  };

  const handleAddBookmark = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!user) return;

    const cleanedUrl = normaliseUrl(url);
    if (!title.trim() || !cleanedUrl) {
      setError("Please provide both a title and a valid URL.");
      return;
    }

    setSaving(true);
    setError(null);

    const { data, error }: PostgrestSingleResponse<Bookmark> = await supabase
      .from("bookmarks")
      .insert({
        title: title.trim(),
        url: cleanedUrl,
        // user_id is filled automatically via default value auth.uid()
      })
      .select("id, title, url, created_at, user_id")
      .single();

    setSaving(false);

    if (error) {
      console.error(error);
      setError("Failed to add bookmark. Please try again.");
      return;
    }

    if (data) {
      setBookmarks((prev) => {
        const exists = prev.some((b) => b.id === data.id);
        if (exists) return prev;
        return [data, ...prev];
      });
    }

    setTitle("");
    setUrl("");
    // Realtime subscription will also emit an INSERT; the
    // handler ignores duplicates so this stays in sync.
  };

  const handleDeleteBookmark = async (id: string) => {
    setError(null);
    // Optimistic update for snappier UI.
    setBookmarks((prev) => prev.filter((b) => b.id !== id));

    const { error } = await supabase.from("bookmarks").delete().eq("id", id);

    if (error) {
      console.error(error);
      setError("Failed to delete bookmark. Please try again.");
      // Reload to recover from any mismatch.
      if (user) {
        void loadBookmarks(user);
      }
    }
  };

  if (loadingUser) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-50 dark:bg-black">
        <div className="rounded-xl border border-zinc-200 bg-white px-8 py-6 text-zinc-800 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100">
          <p className="text-sm font-medium tracking-tight">
            Loading your bookmarks...
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-zinc-50 via-white to-sky-50 px-4 dark:from-black dark:via-zinc-950 dark:to-sky-950/30">
        <main className="w-full max-w-md rounded-3xl border border-zinc-200 bg-white/80 p-8 shadow-xl shadow-sky-100/60 backdrop-blur-md dark:border-zinc-800 dark:bg-zinc-950/80 dark:shadow-none">
          <div className="mb-6 flex items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
                Smart Bookmark
              </h1>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                Sign in with Google to start saving your private bookmarks.
              </p>
            </div>
            <span className="inline-flex items-center rounded-full bg-sky-100 px-3 py-1 text-xs font-medium text-sky-800 dark:bg-sky-900/40 dark:text-sky-100">
              Supabase · Realtime
            </span>
          </div>

          {error && (
            <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-200">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={handleSignIn}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-black px-5 py-3 text-sm font-medium text-white shadow-sm transition hover:bg-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 dark:bg-zinc-50 dark:text-black dark:hover:bg-white"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="h-4 w-4"
            >
              <path
                fill="#EA4335"
                d="M11.99 4.8c1.69 0 2.83.73 3.48 1.34l2.54-2.48C16.8 2.09 14.62 1 11.99 1 7.73 1 4.1 3.49 2.54 7.17l3.04 2.36C6.32 6.72 8.86 4.8 11.99 4.8z"
              />
              <path
                fill="#34A853"
                d="M23.5 12.27c0-.84-.08-1.45-.24-2.09H12v3.8h6.54c-.13.95-.83 2.38-2.39 3.34l3.68 2.85c2.17-2 3.67-4.94 3.67-7.9z"
              />
              <path
                fill="#4A90E2"
                d="M6.58 13.53A4.8 4.8 0 0 1 6.32 12c0-.53.09-1.05.25-1.53L3.54 8.11A7.95 7.95 0 0 0 2 12c0 1.3.31 2.53.86 3.62l3.72-2.09z"
              />
              <path
                fill="#FBBC05"
                d="M11.99 22.96c2.63 0 4.84-.86 6.45-2.35l-3.68-2.85c-.99.62-2.31 1.05-3.77 1.05-3.13 0-5.77-2.12-6.72-5.03L2.54 15.6c1.56 3.68 5.19 6.16 9.45 6.16z"
              />
            </svg>
            <span>Continue with Google</span>
          </button>

          <p className="mt-4 text-xs leading-5 text-zinc-500 dark:text-zinc-500">
            We only support Google sign-in. Your bookmarks are private to your
            account and stay synced in real time across open tabs.
          </p>
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen justify-center bg-gradient-to-br from-zinc-50 via-white to-emerald-50 px-4 py-10 dark:from-black dark:via-zinc-950 dark:to-emerald-950/30">
      <main className="flex w-full max-w-3xl flex-col gap-6 rounded-3xl border border-zinc-200 bg-white/80 p-6 shadow-xl shadow-emerald-100/60 backdrop-blur-md dark:border-zinc-800 dark:bg-zinc-950/80 dark:shadow-none sm:p-8">
        <header className="flex flex-col gap-3 border-b border-zinc-200 pb-4 dark:border-zinc-800 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
              Smart Bookmark
            </h1>
            <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
              Save links just for you, backed by Supabase Realtime. Changes show
              up instantly in any open tab.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden flex-col text-right text-xs text-zinc-500 dark:text-zinc-500 sm:flex">
              <span className="font-medium text-zinc-700 dark:text-zinc-200">
                {user.email}
              </span>
              <span>
                Realtime:{" "}
                <span
                  className={
                    realtimeConnected ? "text-emerald-500" : "text-zinc-400"
                  }
                >
                  {realtimeConnected ? "connected" : "connecting..."}
                </span>
              </span>
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center rounded-full border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-sm transition hover:bg-zinc-50 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
            >
              Sign out
            </button>
          </div>
        </header>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-200">
            {error}
          </div>
        )}

        <section aria-label="Add bookmark">
          <form
            onSubmit={handleAddBookmark}
            className="flex flex-col gap-3 rounded-2xl border border-zinc-200 bg-zinc-50/80 p-4 dark:border-zinc-800 dark:bg-zinc-900/60 sm:flex-row sm:items-center sm:gap-3"
          >
            <div className="flex-1 space-y-2">
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Bookmark title"
                  className="w-full rounded-full border border-zinc-300 bg-white px-4 py-2 text-xs text-zinc-900 shadow-sm outline-none ring-0 transition placeholder:text-zinc-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500"
                />
                <input
                  type="text"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="URL (https://...)"
                  className="w-full rounded-full border border-zinc-300 bg-white px-4 py-2 text-xs text-zinc-900 shadow-sm outline-none ring-0 transition placeholder:text-zinc-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500"
                />
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-500">
                Tip: You only need to paste the domain, we’ll add{" "}
                <code className="rounded bg-zinc-100 px-1 py-0.5 text-[10px] dark:bg-zinc-800">
                  https://
                </code>{" "}
                if it&apos;s missing.
              </p>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center justify-center rounded-full bg-emerald-600 px-5 py-2 text-xs font-medium text-white shadow-sm transition hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-not-allowed disabled:bg-emerald-400 dark:bg-emerald-500 dark:hover:bg-emerald-400"
            >
              {saving ? "Saving..." : "Add bookmark"}
            </button>
          </form>
        </section>

        <section
          aria-label="Your bookmarks"
          className="mt-2 flex-1 rounded-2xl border border-zinc-200 bg-white/80 p-4 dark:border-zinc-800 dark:bg-zinc-950/60"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-zinc-500 dark:text-zinc-400">
              Your bookmarks
            </h2>
            <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
              {bookmarks.length} saved
            </span>
          </div>

          {bookmarks.length === 0 ? (
            <p className="rounded-xl border border-dashed border-zinc-200 bg-zinc-50 px-4 py-6 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-500">
              You don&apos;t have any bookmarks yet. Add your first link above
              and watch it appear instantly in any other open tab.
            </p>
          ) : (
            <ul className="space-y-2">
              {bookmarks.map((bookmark) => (
                <li
                  key={bookmark.id}
                  className="group flex items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2.5 text-xs text-zinc-800 transition hover:border-emerald-400 hover:bg-emerald-50/70 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-100 dark:hover:border-emerald-500/80 dark:hover:bg-emerald-950/40"
                >
                  <div className="min-w-0 flex-1">
                    <a
                      href={bookmark.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block truncate font-medium text-zinc-900 underline-offset-2 hover:underline dark:text-zinc-50"
                    >
                      {bookmark.title}
                    </a>
                    <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                      {bookmark.url}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteBookmark(bookmark.id)}
                    className="inline-flex h-7 w-7 flex-none items-center justify-center rounded-full border border-transparent text-zinc-400 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:hover:border-red-900/60 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                    aria-label="Delete bookmark"
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      className="h-3.5 w-3.5"
                    >
                      <path
                        d="M9 3h6a1 1 0 0 1 .993.883L16 4v1h4a1 1 0 0 1 .117 1.993L20 7h-1v11a3 3 0 0 1-2.824 2.995L16 21H8a3 3 0 0 1-2.995-2.824L5 18V7H4a1 1 0 0 1-.117-1.993L4 5h4V4a1 1 0 0 1 .883-.993L9 3h6-6Zm6 4H9v11h6V7Z"
                        fill="currentColor"
                      />
                    </svg>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <footer className="mt-2 flex items-center justify-between border-t border-zinc-200 pt-3 text-[11px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-500">
          <span>Private per account · Powered by Supabase</span>
          <span>Opens fine on Vercel · Next.js App Router</span>
        </footer>
      </main>
    </div>
  );
}
