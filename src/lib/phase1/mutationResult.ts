export type Phase1MutationFailureStatus =
  | "validation"
  | "conflict"
  | "forbidden"
  | "not-found";

export type Phase1MutationResult<T = undefined> =
  | { status: "success"; data: T }
  | {
      status: Phase1MutationFailureStatus;
      message: string;
      fieldErrors?: Record<string, string[]>;
    };

export function phase1Success<T>(data: T): Phase1MutationResult<T> {
  return { status: "success", data };
}

export function phase1Failure(
  status: Phase1MutationFailureStatus,
  message: string,
  fieldErrors?: Record<string, string[]>,
): Phase1MutationResult<never> {
  return { status, message, fieldErrors };
}

export function requirePhase1Success<T>(result: Phase1MutationResult<T>): T {
  if (result.status !== "success") throw new Error(result.message);
  return result.data;
}
