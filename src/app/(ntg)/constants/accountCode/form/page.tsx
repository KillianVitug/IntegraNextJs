"use client";

import { useState, useEffect, useCallback } from "react";
import AccountCodeForm from "./AccountCodeForm";
import AccountCodeTable from "./AccountCodeTable";
import { SelectAccountCodeSchemaType } from "@/zod-schemas/accountCode";
import { PayrollPageHeader, PayrollWorkspaceNav } from "@/app/(ntg)/payroll/PayrollPageNav";


export default function AccountCodePage() {
    const [accountCode, setaccountCode] = useState<SelectAccountCodeSchemaType[]>([]);
    const [selected, setSelected] = useState<SelectAccountCodeSchemaType | null>(null);

      // 🔹 Fetcher function
    const loadAccountCode = useCallback(async () => {
        const res = await fetch("/api/constants/accountCode");
        const data = await res.json();
        setaccountCode(data);
    }, []);

    useEffect(() => {
        loadAccountCode();
    }, [loadAccountCode]);

    return (
        <div className="flex flex-col gap-4 pb-12 [&_button]:min-h-11">
          <PayrollWorkspaceNav activeSection="accountCodeDefinitions" variant="workshop" />
          <PayrollPageHeader
            title="Account-code definitions"
            description="Define how earnings and deductions are classified and labeled. These settings influence payroll calculations; they do not determine whether an employee is legally covered or whether a deduction is authorized."
            showPayrollContext={false}
            contextItems={[{label:"Permission",value:"Constants management"}]}
          />
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-100">
            <p className="font-semibold">Configuration safeguard</p>
            <p className="mt-1">Use earning, deduction, tax, and 13th-month settings only after confirming the applicable law and any more favorable company or CBA benefit. Saving a code does not authorize a wage deduction.</p>
          </div>
          <AccountCodeForm
            selectedAccountCode={selected}
            onResetSelection={() => setSelected(null)}
            onRefresh={loadAccountCode} // 🔹 new
          />
          <AccountCodeTable
            accountCode={accountCode}
            onRowSelect={(row) => setSelected(row)}
          />
        </div>
      );
    }
