"use client";

import { useEffect, useRef, useState } from "react";
import WorkspaceWordmark from "../components/WorkspaceWordmark";
import { useRouter } from "next/navigation";
import RateLimits from './RateLimits';
import LiveCredits, { useLiveCredits } from './LiveCredits';
import Link from "next/link";
import { createBrowserClient } from "@supabase/ssr";
import {
  Check,
  Clock,
  ExternalLink,
  LogOut,
  Mail,
  RefreshCw,
  Star,
  WalletCards,
  X,
} from "lucide-react";
import { toast } from "@/components/Toast";
import {
  PAYMENT_STATUS,
  appearsInManualPaymentHistory,
} from "@/lib/paymentApprovalRules.mjs";
import { manualRevenueDate, summarizeManualPayments } from "@/lib/adminRevenue.mjs";
import styles from "./admin.module.css";

import "../globals.css";

const EMPTY_REVENUE = { today: 0, month: 0, overall: 0 };
const COST_PER_PROJECT = 2;
const PENDING_TOP_UP_REFRESH_MS = 15_000;
const pesoFormatter = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

function formatPeso(value) {
  return pesoFormatter.format(Number(value || 0));
}

function formatDate(value) {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

const periodDate = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", timeZone: "UTC",
});

function PaymentPeriod({ label, amount, period, overall, dates }) {
  return (
    <div className={overall ? styles.periodItem + " " + styles.periodOverall : styles.periodItem}>
      <span>{label}{dates && <small className={styles.periodDates}> · {dates}</small>}</span>
      <strong>{formatPeso(amount)}</strong>
      {period && (
        <small className={styles.paymentCounts}>
          {period.payments.toLocaleString()} {period.payments === 1 ? "payment" : "payments"}
          {" · "}{period.customers.toLocaleString()} {period.customers === 1 ? "customer" : "customers"}
        </small>
      )}
    </div>
  );
}

function RevenueCard({ title, description, revenue, tone, children, historical = false }) {
  const hasWeek = Boolean(revenue.periods?.week);
  const today = hasWeek && new Date(revenue.todayDate);
  const range = (start, end = today) => periodDate.formatRange(new Date(start), new Date(end));
  return (
    <article className={styles.revenueCard} data-tone={tone}>
      <div className={styles.revenueHeader}>
        <div>
          <p className={styles.cardEyebrow}>{title}</p>
          <p className={styles.cardDescription}>{description}</p>
        </div>
        {children}
      </div>
      <div className={styles.periodGrid} data-week={hasWeek}>
        <PaymentPeriod label={historical ? "Selected day" : "Today"} amount={revenue.today} period={revenue.periods?.today}
          dates={hasWeek && periodDate.format(today)} />
        {hasWeek && (
          <PaymentPeriod label={historical ? "Week to date" : "This week"} amount={revenue.week} period={revenue.periods.week}
            dates={range(revenue.weekStart, historical ? today : revenue.weekEnd)} />
        )}
        <PaymentPeriod label={historical ? "Month to date" : "This month"} amount={revenue.month} period={revenue.periods?.month}
          dates={hasWeek && range(revenue.todayDate.slice(0, 7) + "-01")} />
        <PaymentPeriod label={historical ? "Total to date" : "Overall"} amount={revenue.overall} period={revenue.periods?.overall} overall />
      </div>
    </article>
  );
}

function MetricCard({ label, value, detail, tone = "neutral" }) {
  return (
    <article className={styles.metricCard} data-tone={tone}>
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
        {detail && <small>{detail}</small>}
      </div>
    </article>
  );
}

function SectionHeader({ title, description, count }) {
  return (
    <div className={styles.sectionHeader}>
      <div>
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {typeof count === "number" && <span className={styles.countBadge}>{count}</span>}
    </div>
  );
}

function EmptyState({ title, description }) {
  return (
    <div className={styles.emptyState}>
      <Check size={22} aria-hidden="true" />
      <strong>{title}</strong>
      <span>{description}</span>
    </div>
  );
}

export default function AdminDashboard() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [requests, setRequests] = useState([]);
  const [storeRequests, setStoreRequests] = useState([]);
  const [storeStats, setStoreStats] = useState({ pending: 0, fulfilled: 0, rejected: 0, total: 0 });
  const [revenue, setRevenue] = useState({ syncraft: EMPTY_REVENUE, store: EMPTY_REVENUE });
  const [approvedRequests, setApprovedRequests] = useState([]);
  const [reportDate, setReportDate] = useState("");
  const [reviews, setReviews] = useState([]);
  const [totalProjects, setTotalProjects] = useState(0);
  const [processingId, setProcessingId] = useState(null);
  const [storeProcessingId, setStoreProcessingId] = useState(null);
  const [storeProcessingAction, setStoreProcessingAction] = useState(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [hasNewRequests, setHasNewRequests] = useState(false);
  const pendingRequestVersion = useRef(0);
  const dashboardVersion = useRef(0);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const router = useRouter();

  const [supabase] = useState(() => createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  ));

  const liveCredits = useLiveCredits(supabase, user);

  const fetchRequests = async (token, options = {}) => {
    const version = ++pendingRequestVersion.current;
    const fullVersion = options.pendingOnly ? null : ++dashboardVersion.current;
    if (!options.silent) setLoading(true);
    if (options.manual) setIsRefreshing(true);
    try {
      const response = await fetch(options.pendingOnly ? "/api/admin/get-dashboard?view=pending-top-ups" : "/api/admin/get-dashboard?view=overview", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: options.signal,
      });
      const data = await response.json();
      if (options.signal?.aborted || (!options.pendingOnly && fullVersion !== dashboardVersion.current)) return false;
      if (response.status === 401 && !options.authRetried) {
        const { data: refreshedAuth, error: refreshError } = await supabase.auth.refreshSession();
        const refreshedToken = refreshedAuth.session?.access_token;
        if (!refreshError && refreshedToken) {
          return fetchRequests(refreshedToken, { ...options, authRetried: true });
        }
      }
      if (!response.ok) {
        const requestError = new Error(
          response.status === 401
            ? "Your session expired. Please sign in again."
            : data.error || "Failed to load admin data"
        );
        requestError.status = response.status;
        throw requestError;
      }

      if (!options.pendingOnly && !data.revenue?.syncraft?.periods?.week) {
        throw new Error("Could not verify all payments. Refresh to retry.");
      }
      const requestRows = data.requests || [];
      if (version === pendingRequestVersion.current) {
        setRequests(
          requestRows
            .filter((request) => request.status === "pending")
            .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
        );
      }
      if (options.pendingOnly) return true;
      setRefreshFailed(false);
      setApprovedRequests(requestRows.filter((request) => appearsInManualPaymentHistory(request.status)));
      setStoreRequests((data.storeRequests || []).filter((request) => request.status === "pending"));
      setStoreStats({ pending: 0, fulfilled: 0, rejected: 0, total: 0, ...(data.storeStats || {}) });
      setRevenue({
        syncraft: { ...EMPTY_REVENUE, ...(data.revenue?.syncraft || {}) },
        store: { ...EMPTY_REVENUE, ...(data.revenue?.store || {}) },
      });
      setReviews(data.reviews || []);
      setTotalProjects(Number(data.totalProjects || 0));
      if (options.manual) setHasNewRequests(false);
      return true;
    } catch (error) {
      if (options.pendingOnly || options.signal?.aborted || fullVersion !== dashboardVersion.current) return false;
      const unauthorized = error.status === 401 || error.status === 403;
      setRefreshFailed(!unauthorized);
      if (error.status === 401) {
        await supabase.auth.signOut({ scope: "local" });
      }
      toast.error(error.message || "Failed to load admin data");
      if (!unauthorized) console.error(error);
      return unauthorized ? false : null;
    } finally {
      if (fullVersion === dashboardVersion.current) {
        setLoading(false);
        setIsRefreshing(false);
      }
    }
  };

  useEffect(() => {
    let fallbackInterval;
    let pendingRefreshInterval;
    let pendingRefreshRunning = false;
    let realtimeChannel;
    const controller = new AbortController();

    const refreshPendingTopUps = async () => {
      if (controller.signal.aborted || pendingRefreshRunning || document.visibilityState !== "visible") return;
      pendingRefreshRunning = true;
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session && !controller.signal.aborted) {
          await fetchRequests(session.access_token, { silent: true, pendingOnly: true, signal: controller.signal });
        }
      } catch (error) {
        if (!controller.signal.aborted) console.error("[Admin] Pending top-ups refresh failed:", error);
      } finally {
        pendingRefreshRunning = false;
      }
    };

    const checkAdmin = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (controller.signal.aborted) return;
      if (!session) {
        setLoading(false);
        router.replace("/");
        return;
      }

      const isAuthorized = await fetchRequests(session.access_token, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (isAuthorized === null) return;
      if (!isAuthorized) {
        router.replace("/");
        return;
      }
      setUser(session.user);

      const refreshDashboard = async () => {
        if (controller.signal.aborted || document.visibilityState !== "visible") return;
        const { data: { session: current } } = await supabase.auth.getSession();
        if (current && !controller.signal.aborted) {
          await fetchRequests(current.access_token, { silent: true, signal: controller.signal });
        }
      };
      document.addEventListener("visibilitychange", refreshDashboard, { signal: controller.signal });
      realtimeChannel = supabase
        .channel("admin_payment_requests")
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "payment_requests" }, (payload) => {
          toast.success(`New payment from ${payload.new?.email || "a user"}`);
          setHasNewRequests(true);
          void refreshPendingTopUps();
        })
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "payment_requests" }, refreshDashboard)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "store_requests" }, (payload) => {
          toast.success(`New store request from ${payload.new?.email || "a customer"}`);
          void refreshDashboard();
        })
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "store_requests" }, refreshDashboard)
        .subscribe();

      pendingRefreshInterval = setInterval(refreshPendingTopUps, PENDING_TOP_UP_REFRESH_MS);
      fallbackInterval = setInterval(refreshDashboard, 5 * 60_000);
    };

    checkAdmin();
    return () => {
      controller.abort();
      clearInterval(pendingRefreshInterval);
      if (fallbackInterval) clearInterval(fallbackInterval);
      if (realtimeChannel) supabase.removeChannel(realtimeChannel);
    };
  }, [supabase, router]);

  useEffect(() => {
    const pendingTotal = requests.length + storeRequests.length;
    document.title = pendingTotal
      ? `(${pendingTotal}) Admin Dashboard - Syncraft`
      : "Admin Dashboard - Syncraft";
  }, [requests.length, storeRequests.length]);

  const handleManualRefresh = async () => {
    liveCredits.refresh.current?.();
    const { data: { session } } = await supabase.auth.getSession();
    if (session) fetchRequests(session.access_token, { silent: true, manual: true });
  };

  const handleStoreRequestStatus = async (request, status) => {
    setStoreProcessingId(request.id);
    setStoreProcessingAction(status);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Admin session expired.");

      const response = await fetch("/api/admin/store-requests", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ requestId: request.id, status }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not update store request.");

      setStoreRequests((current) => current.filter((item) => item.id !== request.id));
      setStoreStats((current) => ({
        ...current,
        pending: Math.max(0, current.pending - 1),
        [status]: current[status] + 1,
      }));
      if (status === "fulfilled") {
        const amount = Number(String(request.price || "").replace(/[^0-9.-]/g, "")) || 0;
        setRevenue((current) => ({
          ...current,
          store: {
            today: current.store.today + amount,
            month: current.store.month + amount,
            overall: current.store.overall + amount,
          },
        }));
      }
      toast.success(status === "fulfilled" ? "Store order marked as sent." : "Store request rejected.");
    } catch (error) {
      toast.error(error.message || "Could not update store request.");
    } finally {
      setStoreProcessingId(null);
      setStoreProcessingAction(null);
    }
  };

  const handleRejectStoreRequest = (request) => {
    const confirmed = window.confirm(
      `Reject the purchase request for ${request.product_name} from ${request.email}?`
    );
    if (confirmed) handleStoreRequestStatus(request, "rejected");
  };

  const handleApprove = async (request, markOnly = false) => {
    setProcessingId(request.id);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Admin session expired.");

      const response = await fetch("/api/admin/approve-payment", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ requestId: request.id, markOnly }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);

      if (data.addedCredits) liveCredits.refresh.current?.();
      toast.success(markOnly
        ? "Marked as paid without adding credits."
        : `Approved and added ${data.addedCredits} credits to ${request.email}.`
      );
      await fetchRequests(session.access_token, { silent: true });
    } catch (error) {
      toast.error(error.message || "Failed to approve payment");
    } finally {
      setProcessingId(null);
    }
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    router.push("/");
  };

  if (loading) {
    return (
      <main className={styles.loadingScreen}>
        <RefreshCw className={styles.loadingIcon} size={22} aria-hidden="true" />
        <span>Loading dashboard</span>
      </main>
    );
  }
  if (!user && refreshFailed) {
    return (
      <main className={styles.loadingScreen}>
        <span role="alert">Could not verify all payments. Totals are unavailable.</span>
        <button className={styles.secondaryButton} type="button" onClick={() => window.location.reload()}>Retry</button>
      </main>
    );
  }
  if (!user) return null;

  const estimatedCost = totalProjects * COST_PER_PROJECT;
  const latestDay = revenue.syncraft.todayDate;
  const historical = Boolean(reportDate && reportDate < latestDay);
  const report = historical
    ? summarizeManualPayments(approvedRequests, new Date(reportDate + "T12:00:00+08:00"))
    : revenue.syncraft;
  const manualPayments = report.periods.overall.payments;

  return (
    <main className={styles.page}>
      <div className={styles.shell}>
        <header className={styles.topbar}>
          <button className={styles.brandButton} type="button" onClick={() => router.push("/")}>
            <WorkspaceWordmark />
            <span className={styles.adminLabel}>Admin</span>
          </button>
          <div className={styles.topbarActions}>
            <Link className={styles.secondaryButton} href="/admin/generations">Generation history</Link>
            <Link className={styles.secondaryButton} href="/admin/community">Community logos</Link>
            <Link className={styles.secondaryButton} href="/admin/shop-applications">Shop applications</Link>
            {process.env.NODE_ENV !== "production" && (
              <Link className={styles.secondaryButton} href="/admin/finance">
                <WalletCards size={16} aria-hidden="true" />
                Finance tracker
              </Link>
            )}
            <button className={styles.secondaryButton} type="button" onClick={handleManualRefresh} disabled={isRefreshing}>
              <RefreshCw size={16} className={isRefreshing ? styles.spin : ""} aria-hidden="true" />
              {isRefreshing ? "Refreshing" : "Refresh"}
            </button>
            <button className={styles.iconButton} type="button" onClick={handleLogout} aria-label="Log out" title="Log out">
              <LogOut size={18} aria-hidden="true" />
            </button>
          </div>
        </header>

        <section className={styles.intro}>
          <div>
            <p className={styles.kicker}>Admin dashboard</p>
            <h1>Business overview</h1>
            <p>Revenue, customer payments, credits, and store fulfillment in one place.</p>
          </div>
          <span className={styles.liveBadge} role="status">
            {refreshFailed ? "Refresh failed · showing last successful totals" : <>Updated {formatDate(revenue.syncraft.asOf)} PHT</>}
          </span>
        </section>

        <RateLimits supabase={supabase} />

        <section className={styles.businessSection} aria-labelledby="syncraft-section-title">
          <div className={styles.businessHeading}>
            <div>
              <p className={styles.kicker}>Core platform</p>
              <h2 id="syncraft-section-title">Syncraft</h2>
            </div>
            <span>Philippine time</span>
          </div>
          <div className={styles.businessPanel} data-tone="syncraft">
            <RevenueCard
              title="Manual payment revenue"
              description="By credit date, or submission date if unmatched · Wed–Tue payout week · Philippine time"
              revenue={report}
              historical={historical}
              tone="syncraft"
            >
              <div className={styles.reportControls}>
                <label>
                  Through
                  <input
                    type="date"
                    value={historical ? reportDate : latestDay}
                    max={latestDay}
                    onChange={event => {
                      if (event.target.validity.valid) setReportDate(event.target.value);
                    }}
                  />
                </label>
                {historical && <button type="button" onClick={() => setReportDate("")}>Today</button>}
              </div>
            </RevenueCard>
            <div className={styles.businessMetrics}>
              <MetricCard label="Pending top-ups" value={requests.length.toLocaleString()} detail="Needs review" tone={hasNewRequests ? "alert" : "neutral"} />
              <MetricCard label="Active credits" value={liveCredits.ranked?.total.toLocaleString() ?? "—"} detail={liveCredits.failed ? "Sync delayed" : "Across all accounts"} tone="accent" />
              <MetricCard label="Projects" value={totalProjects.toLocaleString()} detail="Across all accounts" />
              <MetricCard label="Estimated cost" value={formatPeso(estimatedCost)} detail={`${formatPeso(COST_PER_PROJECT)} per project`} />
              <MetricCard label="Average manual payment" value={manualPayments ? formatPeso(report.overall / manualPayments) : "—"} detail={historical ? "Through selected date" : "All approved manual payments"} tone="success" />
            </div>
            <div className={styles.businessDetails}>
        <section className={styles.panel}>
          <SectionHeader title="Pending top-up requests" description="Verify receipts before adding credits." count={requests.length} />
          {requests.length === 0 ? (
            <EmptyState title="All caught up" description="No pending top-up payments to review." />
          ) : (
            <div className={styles.list}>
              {requests.map((request) => (
                <article className={styles.listRow} key={request.id}>
                  <div className={styles.rowBody}>
                    <span className={styles.rowMeta}><Clock size={13} /> {formatDate(request.created_at)}</span>
                    <strong>{request.email}</strong>
                    <span>Plan: <b>{request.plan}</b> · {request.credits || "—"} credits · {request.amount ? formatPeso(request.amount / 100) : "Legacy price"} · Reference: {request.reference_number || "N/A"}</span>
                  </div>
                  <div className={styles.rowActions}>
                    {request.proof_url && <a className={styles.actionButton} href={request.proof_url} target="_blank" rel="noreferrer">Receipt <ExternalLink size={13} /></a>}
                    <button className={styles.actionButton} type="button" onClick={() => handleApprove(request, true)} disabled={processingId === request.id}>Already paid</button>
                    <button className={styles.primaryButton} type="button" onClick={() => handleApprove(request, false)} disabled={processingId === request.id}>
                      <Check size={14} /> {processingId === request.id ? "Approving" : "Approve & add"}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

          <section className={styles.panel}>
            <SectionHeader title="Manual payment history" description="Only Paid entries count toward revenue. Recorded entries are excluded." count={approvedRequests.length} />
            {approvedRequests.length === 0 ? (
              <EmptyState title="No approved payments" description="Approved manual payments appear here." />
            ) : (
              <div className={styles.list}>
                {approvedRequests.map((request) => (
                  <article className={styles.compactRow} key={request.id}>
                    <div className={styles.rowBody}>
                      <span className={styles.rowMeta}>
                        {request.date_source === "linked" ? "Credited" : request.date_source === "matched" ? "Matched credit" : "Submitted"}
                        {" · "}{formatDate(manualRevenueDate(request))}
                      </span>
                      <strong>{request.email}</strong>
                      <span>{request.plan} · {request.credits || "—"} credits · {request.amount ? formatPeso(request.amount / 100) : "Legacy price"} · {request.reference_number || "No reference"}</span>
                    </div>
                    <span className={styles.statusPill} data-status={request.status === PAYMENT_STATUS.ALREADY_PAID ? "recorded" : "paid"}>
                      <Check size={12} /> {request.status === PAYMENT_STATUS.ALREADY_PAID ? "Recorded" : "Paid"}
                    </span>
                  </article>
                ))}
              </div>
            )}
          </section>

        <div className={styles.twoColumnGrid}>
          <section className={styles.panel}>
            <SectionHeader title="Recent reviews" description="Latest customer feedback." count={reviews.length} />
            {reviews.length === 0 ? (
              <EmptyState title="No reviews yet" description="Customer ratings will appear here." />
            ) : (
              <div className={styles.list}>
                {reviews.map((review) => (
                  <article className={styles.reviewRow} key={review.id}>
                    <div className={styles.reviewHeading}>
                      <span>{formatDate(review.created_at)}</span>
                      <strong><Star size={13} fill="currentColor" /> {review.rating}/5</strong>
                    </div>
                    <p>{review.feedback_text || "No written feedback."}</p>
                    <small>{review.name || `Project ${review.id.slice(0, 8)}`}</small>
                  </article>
                ))}
              </div>
            )}
          </section>

          <LiveCredits supabase={supabase} state={liveCredits} />
        </div>

            </div>
          </div>
        </section>

        <section className={styles.businessSection} aria-labelledby="store-section-title">
          <div className={styles.businessHeading}>
            <div>
              <p className={styles.kicker}>Digital products</p>
              <h2 id="store-section-title">Store</h2>
            </div>
          </div>
          <div className={styles.businessPanel} data-tone="store">
            <RevenueCard
              title="Revenue"
              description="Fulfilled product orders"
              revenue={revenue.store}
              tone="store"
            />
            <div className={styles.businessMetrics}>
              <MetricCard label="Pending orders" value={storeStats.pending.toLocaleString()} detail="Needs fulfillment" />
              <MetricCard label="Fulfilled" value={storeStats.fulfilled.toLocaleString()} detail="Orders sent" tone="success" />
              <MetricCard label="Rejected" value={storeStats.rejected.toLocaleString()} detail="Declined requests" />
              <MetricCard label="Total requests" value={storeStats.total.toLocaleString()} detail="All store orders" />
            </div>
            <div className={styles.businessDetails}>
        <section className={styles.panel}>
          <SectionHeader title="Store requests" description="Verify payment, deliver the product, then mark the order as sent." count={storeRequests.length} />
          {storeRequests.length === 0 ? (
            <EmptyState title="No pending store requests" description="New product orders will appear here." />
          ) : (
            <div className={styles.list}>
              {storeRequests.map((request) => (
                <article className={styles.listRow} key={request.id}>
                  <div className={styles.rowBody}>
                    <span className={styles.rowMeta}><Clock size={13} /> {formatDate(request.created_at)}</span>
                    <strong>{request.product_name}</strong>
                    <span>{request.product_type || "Store product"} · {request.email} · <b>{request.price}</b></span>
                  </div>
                  <div className={styles.rowActions}>
                    {request.receipt_url && <a className={styles.actionButton} href={request.receipt_url} target="_blank" rel="noreferrer">Receipt <ExternalLink size={13} /></a>}
                    <a
                      className={styles.actionButton}
                      href={`https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(request.email)}&su=${encodeURIComponent(`Your ${request.product_name} purchase`)}&body=${encodeURIComponent(`Hi,\n\nThank you for purchasing ${request.product_name} (${request.product_type || "Store product"}).\n\nYour file, download link, or license details:\n\n`)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Email <Mail size={13} />
                    </a>
                    <button className={styles.primaryButton} type="button" disabled={storeProcessingId === request.id} onClick={() => handleStoreRequestStatus(request, "fulfilled")}>
                      <Check size={14} /> {storeProcessingId === request.id && storeProcessingAction === "fulfilled" ? "Saving" : "Mark sent"}
                    </button>
                    <button className={styles.dangerButton} type="button" disabled={storeProcessingId === request.id} onClick={() => handleRejectStoreRequest(request)}>
                      <X size={14} /> {storeProcessingId === request.id && storeProcessingAction === "rejected" ? "Rejecting" : "Reject"}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
            </div>
          </div>
        </section>

        <footer className={styles.footer}>
          <span>Syncraft Admin · 2026</span>
          <span><i /> Realtime monitoring active</span>
        </footer>
      </div>
    </main>
  );
}
