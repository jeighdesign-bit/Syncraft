"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { applyBalances, creditChange, CREDIT_PAGE_SIZE, rankBalances } from "@/lib/adminCredits.mjs";
import styles from "./admin.module.css";

async function requestCredits(supabase, signal, ids) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("No session");
  const response = await fetch("/api/admin/credits", {
    method: ids ? "POST" : "GET",
    headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
    cache: "no-store", signal, body: ids ? JSON.stringify({ ids }) : undefined,
  });
  if (!response.ok) throw new Error("Credit refresh failed");
  return response.json();
}

export function useLiveCredits(supabase, user) {
  const [balances, setBalances] = useState(null);
  const [connected, setConnected] = useState(false);
  const [failed, setFailed] = useState(false);
  const [updated, setUpdated] = useState(null);
  const refresh = useRef(null);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    const { signal } = controller;
    let pending = null;
    let repeat = false;
    let online = false;
    let timer;
    let current = null;

    function publish(next) {
      current = next;
      setBalances(next);
      setUpdated(new Date());
    }

    async function reconcile() {
      if (signal.aborted || document.hidden) return;
      if (pending) {
        repeat = true;
        return;
      }
      clearTimeout(timer);
      pending = [];
      try {
        const { balances: rows } = await requestCredits(supabase, signal);
        if (signal.aborted) return;
        // Keep changes received while the snapshot was being paginated.
        publish(applyBalances(null, [...rows, ...pending]));
        setFailed(false);
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        pending = null;
        if (!signal.aborted) {
          timer = setTimeout(reconcile, repeat ? 0 : online ? 30000 : 8000);
          repeat = false;
        }
      }
    }

    refresh.current = reconcile;
    void reconcile();
    document.addEventListener("visibilitychange", reconcile, { signal });
    const channel = supabase.channel("admin-live-credits")
      .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, event => {
        if (signal.aborted) return;
        const change = creditChange(event);
        if (!change) return;
        pending?.push(change);
        if (current && (current.get(change.id) ?? 0) !== change.credits) {
          publish(applyBalances(current, [change]));
        }
      })
      .subscribe(status => {
        if (signal.aborted) return;
        online = status === "SUBSCRIBED";
        setConnected(online);
        void reconcile();
      });
    return () => {
      controller.abort();
      clearTimeout(timer);
      refresh.current = null;
      void supabase.removeChannel(channel);
    };
  }, [supabase, user]);

  const ranked = useMemo(() => balances ? rankBalances(balances) : null, [balances]);
  return { ranked, connected, updated, failed, refresh };
}

export default function LiveCredits({ supabase, state }) {
  const { ranked, connected, updated, failed, refresh } = state;
  const [page, setPage] = useState(0);
  const [details, setDetails] = useState(new Map());
  const [retry, setRetry] = useState(0);
  const [lookupFailed, setLookupFailed] = useState(false);
  const count = ranked?.accounts.length ?? 0;
  const lastPage = Math.max(0, Math.ceil(count / CREDIT_PAGE_SIZE) - 1);
  const offset = Math.min(page, lastPage) * CREDIT_PAGE_SIZE;
  const rows = ranked?.accounts.slice(offset, offset + CREDIT_PAGE_SIZE) ?? [];
  const missing = rows.filter(row => !details.has(row.id)).map(row => row.id).sort().join(",");

  useEffect(() => {
    setLookupFailed(false);
    if (!missing) return;
    const controller = new AbortController();
    const ids = missing.split(",");
    requestCredits(supabase, controller.signal, ids).then(({ accounts }) => {
      if (controller.signal.aborted) return;
      if (!accounts.length) throw new Error("No details returned");
      setDetails(old => new Map([...old, ...accounts.map(account => [account.id, account])]));
    }).catch(() => {
      if (!controller.signal.aborted) setLookupFailed(true);
    });
    return () => controller.abort();
  }, [supabase, missing, retry]);

  const time = updated?.toLocaleTimeString("en-PH", { timeZone: "Asia/Manila" });
  const status = failed ? "Sync delayed" : !ranked ? "Connecting" : connected ? "Live" : "Auto-refresh";
  return (
    <section className={styles.panel} aria-label="Accounts with credits">
      <div className={styles.sectionHeader}>
        <div>
          <h2>Accounts with credits</h2>
          <p className={styles.creditStatus} data-live={connected && !failed && !!ranked}>
            {status}{time && ` · ${time} PHT`}
          </p>
        </div>
        <span className={styles.countBadge}>{ranked ? count.toLocaleString() : "…"}</span>
      </div>
      {(lookupFailed || failed) && (
        <button className={styles.actionButton} onClick={() => { setRetry(n => n + 1); refresh.current?.(); }}>
          {failed ? "Retry balance sync" : "Retry account names"}
        </button>
      )}
      {ranked && !count && <p>No positive balances.</p>}
      {count > 0 && (
        <>
          <div className={styles.list} key={offset}>
            {rows.map(({ id, credits }) => {
              const account = details.get(id);
              return (
                <article className={styles.compactRow} key={id}>
                  <div className={styles.rowBody}>
                    <strong title={account?.email}>{account?.email || `Account ${id.slice(0, 8)}`}</strong>
                    <span>{account?.created_at
                      ? "Joined " + new Date(account.created_at).toLocaleDateString("en-PH", { timeZone: "Asia/Manila" })
                      : !account && !lookupFailed ? "Loading account…" : "Account details unavailable"}</span>
                  </div>
                  <span className={styles.creditBadge} key={credits}>{credits.toLocaleString()} credits</span>
                </article>
              );
            })}
          </div>
          <div className={styles.creditPages}>
            <button className={styles.actionButton} disabled={!offset} onClick={() => setPage(Math.min(page, lastPage) - 1)}>Previous</button>
            <span>{offset + 1}–{offset + rows.length} of {count.toLocaleString()}</span>
            <button className={styles.actionButton} disabled={page >= lastPage} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </>
      )}
    </section>
  );
}
