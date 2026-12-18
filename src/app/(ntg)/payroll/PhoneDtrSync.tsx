"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { phoneDtrStatusAction, syncPhoneDtrAction } from "@/app/actions/attendanceSourceAction";

export type PhoneStatus = NonNullable<Awaited<ReturnType<typeof phoneDtrStatusAction>>>;
const clock = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});
const time = (value: string | null) => value ? clock.format(new Date(value)) : "None recorded";

export function DisabledPhoneSync({ reason }: { reason: string }) {
  return <section className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3 text-sm">
    <p role="status" className="min-w-0 flex-1 basis-64 text-muted-foreground">{reason}</p>
    <Button type="button" variant="outline" disabled>
      <RefreshCw className="mr-2 size-4" />Sync Now
    </Button>
  </section>;
}

export function PhoneDtrSync({ periodId, initial, editing, reload }: {
  periodId: string;
  initial: PhoneStatus;
  editing: boolean;
  reload: () => void;
}) {
  const [status, setStatus] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checkedAt, setCheckedAt] = useState(() => Date.now());
  const pending = useRef(false);
  const polling = useRef(false);
  const requested = useRef(false);
  const [manualReload, setManualReload] = useState(false);
  const changed = manualReload || status.revision !== initial.revision;

  useEffect(() => {
    if (!changed || editing || requested.current) return;
    requested.current = true;
    reload();
  }, [changed, editing, reload]);

  useEffect(() => {
    let stopped = false;
    async function check() {
      if (document.hidden || pending.current || polling.current) return;
      polling.current = true;
      try {
        const result = await phoneDtrStatusAction(periodId);
        if (stopped || pending.current) return;
        if (result) setStatus(result);
        setCheckedAt(Date.now());
        setError(result ? "" : "Phone attendance is unavailable for this period.");
      } catch {
        if (!stopped) setError("Could not check phone attendance. Showing the last loaded totals.");
      } finally {
        polling.current = false;
      }
    }
    const timer = window.setInterval(check, status.fetching ? 5000 : 60000);
    document.addEventListener("visibilitychange", check);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [periodId, status.fetching]);

  async function sync() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await syncPhoneDtrAction(periodId);
      if (!result.ok) return setError(result.error);
      if (result.data.status) setStatus(result.data.status);
      setCheckedAt(Date.now());
      if (["failed", "retry"].includes(result.data.outcome)) {
        setError("Phone records received. DTR refresh is incomplete. Retry Sync Now.");
      } else {
        setManualReload(true);
      }
    } catch {
      setError("Could not confirm sync. Check the connection and retry.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const issues = status.unmatched || status.withheld || status.boundary || status.late || status.cleared;
  const protectedPeriod = status.access !== "editable";
  const syncing = busy || status.fetching;
  if (!status.configured) {
    return <DisabledPhoneSync reason="Phone attendance needs a valid HTTPS server address and payroll read key." />;
  }

  const label = error || (syncing ? "Syncing phone attendance..."
    : status.failed ? "Last phone sync failed or timed out"
    : protectedPeriod ? "Protected period - automatic totals updates paused"
    : changed ? editing ? "New totals available. Save or discard edits to reload." : "Loading updated totals..."
    : editing ? "Save or discard your edits before syncing."
    : status.outdated ? "DTR refresh incomplete. Check attendance sources and retry."
    : !status.syncedAt ? "No successful phone sync recorded"
    : issues || status.review ? "Attendance needs review"
    : checkedAt - Date.parse(status.syncedAt) > 30 * 60000 ? "Last phone sync was over 30 minutes ago"
    : !status.input ? "No matched phone input recorded"
    : "Totals reflect the last phone sync");

  return <section className="mt-3 flex flex-wrap items-start justify-between gap-3 rounded-lg border bg-muted/30 p-3 text-sm">
    <div className="min-w-0 flex-1 basis-64 space-y-1" role="status">
      <p className={error || status.failed ? "font-medium text-destructive" : "font-medium"}>{label}</p>
      <p className="text-xs text-muted-foreground">Last phone sync {time(status.syncedAt)}<br />DTR refresh {time(status.refreshedAt)} (Manila time)</p>
      {!!issues && <p>Unmatched {status.unmatched} &middot; Withheld {status.withheld} &middot; Boundary reviews {status.boundary} &middot; Late changes {status.late} &middot; Cleared {status.cleared}</p>}
      <p className="text-xs text-muted-foreground">Offline uploads may still arrive. Missing punches do not establish absence.</p>
      {status.pending && !protectedPeriod && <p>Provisional totals. Review corrections and holds before using Refresh Stored Summaries for payroll.</p>}
    </div>
    <Button type="button" variant="outline" onClick={sync} disabled={syncing || editing || protectedPeriod || changed}>
      <RefreshCw className={syncing ? "mr-2 size-4 animate-spin" : "mr-2 size-4"} />
      {syncing ? "Syncing..." : "Sync Now"}
    </Button>
  </section>;
}
