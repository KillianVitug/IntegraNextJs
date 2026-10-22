import { requireEmployee } from "@/lib/auth/server";
import {
  cancelProfileChangeRequestAction,
  listMyProfileChangeRequests,
  loadPersonalProfile,
  submitProfileChangeRequestAction,
} from "@/app/actions/profileChangeAction";
import { PageHeader } from "@/components/layout/page-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const metadata = { title: "Profile Change Requests" };

export default async function EmployeeProfileRequestsPage() {
  const auth = await requireEmployee({ redirectTo: "/" });
  const [profile, requests] = await Promise.all([
    loadPersonalProfile(auth.employeeId),
    listMyProfileChangeRequests(auth.employeeId),
  ]);
  if (!profile) return <p>Employee profile not found.</p>;
  const hasPending = requests.some((request) => request.status === "Pending");

  return (
    <div className="space-y-6 p-4 md:p-6">
      <PageHeader
        title="Profile Change Requests"
        description="Request corrections to personal details. HR reviews every submitted change."
      />

      <form action={submitProfileChangeRequestAction} className="grid gap-4 rounded-lg border p-4 md:grid-cols-3">
        <Field label="First name" name="firstName" value={profile.firstName} required />
        <Field label="Middle name" name="middleName" value={profile.middleName} />
        <Field label="Last name" name="lastName" value={profile.lastName} required />
        <Field label="Suffix" name="suffix" value={profile.suffix} />
        <Field label="Address" name="address" value={profile.address} />
        <Field label="Email" name="email" value={profile.email} type="email" />
        <Field label="Telephone" name="telephoneNo" value={profile.telephoneNo} />
        <Field label="Birthday" name="birthday" value={profile.birthday} type="date" />
        <div className="space-y-2">
          <Label htmlFor="civilStatus">Civil status</Label>
          <select id="civilStatus" name="civilStatus" defaultValue={profile.civilStatus ?? ""} className="h-10 w-full rounded-md border bg-background px-3">
            <option value="">Not specified</option><option>Single</option><option>Married</option>
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="gender">Gender</Label>
          <select id="gender" name="gender" defaultValue={profile.gender ?? ""} className="h-10 w-full rounded-md border bg-background px-3">
            <option value="">Not specified</option><option>Male</option><option>Female</option>
          </select>
        </div>
        <div className="space-y-2 md:col-span-2">
          <Label htmlFor="requestReason">Reason (optional)</Label>
          <Input id="requestReason" name="requestReason" maxLength={1000} />
        </div>
        <div className="md:col-span-3">
          <Button type="submit" disabled={hasPending}>Submit request</Button>
          {hasPending ? <p className="mt-2 text-sm text-muted-foreground">Cancel or wait for HR to review your pending request before submitting another.</p> : null}
        </div>
      </form>

      <div className="space-y-3">
        <h2 className="text-xl font-semibold">Request history</h2>
        {requests.map((request) => (
          <article key={request.id} className="rounded-lg border p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-medium">{request.status}</p>
                <p className="text-xs text-muted-foreground">{request.createdAt.toLocaleString()}</p>
              </div>
              {request.status === "Pending" ? (
                <form action={cancelProfileChangeRequestAction}>
                  <input type="hidden" name="requestId" value={request.id} />
                  <Button type="submit" variant="outline" size="sm">Cancel</Button>
                </form>
              ) : null}
            </div>
            <dl className="mt-3 grid gap-2 text-sm md:grid-cols-2">
              {Object.entries(request.proposedValues).map(([key, value]) => (
                <div key={key}><dt className="font-medium">{key}</dt><dd>{String(request.originalValues[key as keyof typeof request.originalValues] ?? "—")} → {String(value ?? "—")}</dd></div>
              ))}
            </dl>
            {request.reviewerNote ? <p className="mt-3 text-sm">HR note: {request.reviewerNote}</p> : null}
          </article>
        ))}
        {requests.length === 0 ? <p className="text-sm text-muted-foreground">No profile change requests yet.</p> : null}
      </div>
    </div>
  );
}

function Field({ label, name, value, type = "text", required = false }: { label: string; name: string; value: string | null; type?: string; required?: boolean }) {
  return <div className="space-y-2"><Label htmlFor={name}>{label}</Label><Input id={name} name={name} type={type} defaultValue={value ?? ""} required={required} /></div>;
}
