"use server";
import { requireManager } from "@/lib/auth/server";
import { readCorrection, previewCorrection, retryCorrectionRefresh, submitCorrection } from "@/lib/manager/biometrics";
import { CorrectionError, type Command, type Selection } from "@/lib/manager/biometricModel";

async function run<T>(operation:(accountId:string)=>Promise<T>) {
  const auth = await requireManager({ redirectTo:"/" });
  try {
    if (auth.role !== "MANAGER") throw new CorrectionError("Manager access required.");
    return {ok:true as const,data:await operation(auth.accountId)};
  } catch (error) {
    return {ok:false as const,error:error instanceof CorrectionError ? error.message :
      "This correction is unavailable. Check branch access, dates and payroll protection with Payroll Admin."};
  }
}

export async function loadBiometrics(target: Selection, absence = false) { return run(id=>readCorrection(id,target,undefined,absence===true)); }
export async function previewBiometrics(input: Command) { return run(id=>previewCorrection(id,input)); }
export async function retryBiometricsRefresh(target: Selection) { return run(id=>retryCorrectionRefresh(id,target)); }
export async function submitBiometrics(input: Command) { return run(id=>submitCorrection(id,input)); }
