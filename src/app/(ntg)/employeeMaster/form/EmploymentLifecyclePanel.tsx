import {
  cancelEmploymentStatusAction,
  scheduleEmploymentStatusAction,
} from "@/app/actions/employmentLifecycleAction";
import { employmentStatusEnum } from "@/db/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type EventRow = {
  id: string;
  previousStatus: string | null;
  nextStatus: string;
  effectiveDate: string;
  state: "Scheduled" | "Applied" | "Cancelled";
  reason: string;
  requiresFinalPay: boolean;
  cancellationReason: string | null;
};

function displayStatus(status: string | null) {
  return status === "Finished Conctract" ? "Finished Contract" : status ?? "Not set";
}

export function EmploymentLifecyclePanel({
  employeeId,
  events,
}: {
  employeeId: string;
  events: EventRow[];
}) {
  const scheduled = events.find((event) => event.state === "Scheduled");

  return (
    <section className="mt-8 space-y-4 rounded-lg border p-4">
      <div>
        <h2 className="text-xl font-semibold">Employment lifecycle</h2>
        <p className="text-sm text-muted-foreground">
          Schedule an effective-dated status change. Separation disables access on the effective date.
        </p>
      </div>

      {!scheduled ? (
        <form action={scheduleEmploymentStatusAction} className="grid gap-3 md:grid-cols-4">
          <input type="hidden" name="employeeId" value={employeeId} />
          <div className="space-y-2">
            <Label htmlFor="nextStatus">Next status</Label>
            <select id="nextStatus" name="nextStatus" className="h-10 w-full rounded-md border bg-background px-3" required>
              {employmentStatusEnum.enumValues.map((status) => <option key={status} value={status}>{displayStatus(status)}</option>)}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="effectiveDate">Access/status effective date</Label>
            <Input id="effectiveDate" name="effectiveDate" type="date" required />
          </div>
          <div className="space-y-2 md:col-span-2">
            <Label htmlFor="employmentReason">Reason</Label>
            <Input id="employmentReason" name="reason" minLength={3} maxLength={2000} required />
          </div>
          <div className="md:col-span-4"><Button type="submit">Schedule transition</Button></div>
        </form>
      ) : (
        <div className="rounded-md border bg-muted/30 p-3">
          <p className="font-medium">Scheduled: {displayStatus(scheduled.nextStatus)} on {scheduled.effectiveDate}</p>
          <p className="text-sm">{scheduled.reason}</p>
          <form action={cancelEmploymentStatusAction} className="mt-3 flex max-w-xl gap-2">
            <input type="hidden" name="eventId" value={scheduled.id} />
            <Input name="cancellationReason" placeholder="Cancellation reason" minLength={3} required />
            <Button type="submit" variant="outline">Cancel transition</Button>
          </form>
        </div>
      )}

      <div className="space-y-2">
        <h3 className="font-medium">History</h3>
        {events.map((event) => (
          <div key={event.id} className="rounded-md border p-3 text-sm">
            <p><strong>{event.state}</strong> · {displayStatus(event.previousStatus)} → {displayStatus(event.nextStatus)} · {event.effectiveDate}</p>
            <p>{event.reason}</p>
            {event.requiresFinalPay ? <p className="text-amber-700">Final-pay follow-up required (Phase 5).</p> : null}
            {event.cancellationReason ? <p>Cancelled: {event.cancellationReason}</p> : null}
          </div>
        ))}
        {events.length === 0 ? <p className="text-sm text-muted-foreground">No employment events recorded.</p> : null}
      </div>
    </section>
  );
}
